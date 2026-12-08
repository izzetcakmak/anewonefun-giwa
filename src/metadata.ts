/**
 * Token image and metadata, stored on Walrus Testnet straight from the browser.
 *
 * The person picks an image from their device; it is checked by its first bytes (not its file
 * name), uploaded as a permanent blob, and then a small JSON document {name, symbol, description,
 * image} is uploaded the same way. The launch's metadata URI points at that JSON.
 *
 * Walrus Testnet: 1-day epochs, at most 53 epochs ahead, no persistence guarantee (the network can
 * reset). That matches a GIWA Sepolia testnet launchpad, and nothing here needs an API key.
 * Source: https://docs.wal.app/docs/system-overview/available-networks
 */

export const WALRUS_PUBLISHER = "https://publisher.walrus-testnet.walrus.space";
export const WALRUS_AGGREGATOR = "https://aggregator.walrus-testnet.walrus.space";
/** The maximum Walrus Testnet accepts: 53 one-day epochs, about 53 days. */
export const STORAGE_EPOCHS = 53;
export const MAX_IMAGE_BYTES = 1_048_576;
export const DESCRIPTION_MAX = 280;

export type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0): boolean =>
  signature.every((value, index) => bytes[offset + index] === value);

/**
 * Identify an image by its magic bytes. SVG is deliberately not accepted: it can carry script, and
 * a token image has no need for it.
 */
export function sniffImageType(bytes: Uint8Array): ImageType | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif"; // "GIF8"
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp"; // RIFF....WEBP
  return undefined;
}

export type ImageCheck = { readonly ok: true; readonly type: ImageType } | { readonly ok: false; readonly error: string };

export function checkImage(bytes: Uint8Array): ImageCheck {
  if (bytes.length === 0) return { ok: false, error: "The image file is empty." };
  if (bytes.length > MAX_IMAGE_BYTES) {
    return { ok: false, error: `The image is ${(bytes.length / 1_048_576).toFixed(2)} MB; the limit is 1 MB.` };
  }
  const type = sniffImageType(bytes);
  if (!type) return { ok: false, error: "Use a PNG, JPEG, GIF or WebP image." };
  return { ok: true, type };
}

export interface StoredBlob {
  readonly blobId: string;
  /** Epoch until which the blob is stored (exclusive), when the publisher reports it. */
  readonly endEpoch?: number;
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined;
const pick = (o: Json | undefined, ...keys: string[]): unknown => {
  if (!o) return undefined;
  for (const key of keys) if (key in o) return o[key];
  return undefined;
};

const BLOB_ID = /^[A-Za-z0-9_-]{20,100}$/;

/**
 * Read a publisher's store result. The published schema mixes snake_case and camelCase field
 * names, so both spellings are accepted. Anything without a well-formed blob id is rejected.
 */
export function parseStoreResult(body: unknown): StoredBlob {
  const root = obj(body);
  const created = obj(pick(root, "newlyCreated"));
  const certified = obj(pick(root, "alreadyCertified"));
  let blobId: unknown;
  let endEpoch: unknown;
  if (created) {
    const blob = obj(pick(created, "blobObject", "blob_object"));
    blobId = pick(blob, "blobId", "blob_id");
    endEpoch = pick(obj(pick(blob, "storage")), "endEpoch", "end_epoch");
  } else if (certified) {
    blobId = pick(certified, "blobId", "blob_id");
    endEpoch = pick(certified, "endEpoch", "end_epoch");
  } else {
    throw new Error("Walrus did not confirm the upload.");
  }
  if (typeof blobId !== "string" || !BLOB_ID.test(blobId)) throw new Error("Walrus returned no valid blob id.");
  return typeof endEpoch === "number" && Number.isSafeInteger(endEpoch) ? { blobId, endEpoch } : { blobId };
}

export const blobUrl = (blobId: string): string => `${WALRUS_AGGREGATOR}/v1/blobs/${encodeURIComponent(blobId)}`;

export interface TokenMetadata {
  readonly name: string;
  readonly symbol: string;
  readonly description: string;
  readonly image: string;
}

/** The JSON the launch's metadata URI points at. Built with JSON.stringify, never by hand. */
export function buildMetadata(input: TokenMetadata): string {
  const description = input.description.trim();
  if (description.length > DESCRIPTION_MAX) throw new Error(`Description is longer than ${DESCRIPTION_MAX} characters.`);
  return JSON.stringify({
    name: input.name.trim(),
    symbol: input.symbol.trim(),
    description,
    image: input.image,
  });
}

/** Upload bytes as a permanent Walrus blob. One request; errors are reported, never retried. */
export async function storeBlob(
  bytes: Uint8Array | string,
  contentType: string,
  fetchImpl: typeof fetch = fetch,
): Promise<StoredBlob> {
  const url = `${WALRUS_PUBLISHER}/v1/blobs?epochs=${STORAGE_EPOCHS}&permanent=true`;
  const response = await fetchImpl(url, { method: "PUT", headers: { "Content-Type": contentType }, body: bytes as BodyInit });
  if (!response.ok) {
    const reason = response.status === 413 ? "the file is too large for the publisher" : `HTTP ${response.status}`;
    throw new Error(`Walrus upload failed: ${reason}.`);
  }
  return parseStoreResult(await response.json());
}

export interface UploadedToken {
  readonly image: StoredBlob;
  readonly metadata: StoredBlob;
  readonly metadataURI: string;
  readonly imageURL: string;
}

/** Image first, then the metadata JSON that names it. */
export async function uploadTokenMetadata(
  image: { bytes: Uint8Array; type: ImageType },
  fields: Omit<TokenMetadata, "image">,
  onStep: (step: "image" | "metadata") => void = () => {},
  fetchImpl: typeof fetch = fetch,
  reuseImage?: StoredBlob,
): Promise<UploadedToken> {
  onStep("image");
  const storedImage = reuseImage ?? (await storeBlob(image.bytes, image.type, fetchImpl));
  const imageURL = blobUrl(storedImage.blobId);
  onStep("metadata");
  const json = buildMetadata({ ...fields, image: imageURL });
  const storedMetadata = await storeBlob(json, "application/json", fetchImpl);
  return { image: storedImage, metadata: storedMetadata, metadataURI: blobUrl(storedMetadata.blobId), imageURL };
}

/** Anything read back from a launch is limited to this many bytes before it is parsed. */
export const METADATA_READ_MAX = 16_384;

const BLOB_PREFIX = `${WALRUS_AGGREGATOR}/v1/blobs/`;

/** True only for a blob URL on the reviewed Walrus aggregator, with a well-formed blob id. */
export function isWalrusBlobUrl(uri: string): boolean {
  if (!uri.startsWith(BLOB_PREFIX)) return false;
  const id = decodeURIComponent(uri.slice(BLOB_PREFIX.length));
  return BLOB_ID.test(id);
}

export interface ReadMetadata {
  readonly description: string;
  /** A Walrus blob URL, or "" when the metadata names no usable image. */
  readonly image: string;
}

/**
 * Read a launch's metadata JSON back for display. Only Walrus blob URLs from the reviewed
 * aggregator are fetched, the body is capped, and the image is kept only if it is also such a URL.
 * Anything else reads as "no metadata" rather than an error, because a launch can name any URI.
 */
export async function readWalrusMetadata(uri: string, fetchImpl: typeof fetch = fetch): Promise<ReadMetadata | undefined> {
  if (!isWalrusBlobUrl(uri)) return undefined;
  const response = await fetchImpl(uri, { method: "GET", credentials: "omit", referrerPolicy: "no-referrer" });
  if (!response.ok) return undefined;
  const text = await response.text();
  if (text.length > METADATA_READ_MAX) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  const description = typeof record.description === "string" ? record.description.slice(0, DESCRIPTION_MAX) : "";
  const image = typeof record.image === "string" && isWalrusBlobUrl(record.image) ? record.image : "";
  return { description, image };
}
