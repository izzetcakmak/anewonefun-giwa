import { describe, expect, it, vi } from "vitest";
import {
  blobUrl,
  buildMetadata,
  checkImage,
  MAX_IMAGE_BYTES,
  parseStoreResult,
  sniffImageType,
  STORAGE_EPOCHS,
  uploadTokenMetadata,
  WALRUS_AGGREGATOR,
  WALRUS_PUBLISHER,
} from "../src/metadata";

const bytes = (...values: number[]): Uint8Array => new Uint8Array([...values, ...new Array(16).fill(0)]);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0);
const GIF = bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61);
const WEBP = bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const BLOB = "M4hsZGQ1oCktdzegB6HnI6Mi28S2nqOPHxK-W7_4BUk";

describe("image checks", () => {
  it("recognises PNG, JPEG, GIF and WebP by their first bytes", () => {
    expect(sniffImageType(PNG)).toBe("image/png");
    expect(sniffImageType(JPEG)).toBe("image/jpeg");
    expect(sniffImageType(GIF)).toBe("image/gif");
    expect(sniffImageType(WEBP)).toBe("image/webp");
  });

  it("rejects SVG and anything that is not an image, whatever its name", () => {
    expect(checkImage(SVG).ok).toBe(false);
    expect(checkImage(new TextEncoder().encode("hello")).ok).toBe(false);
    expect(checkImage(new Uint8Array()).ok).toBe(false);
  });

  it("rejects images over 1 MB", () => {
    const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
    big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const result = checkImage(big);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("1 MB");
  });
});

describe("Walrus store result", () => {
  it("reads a newly created blob (camelCase)", () => {
    expect(parseStoreResult({ newlyCreated: { blobObject: { blobId: BLOB, storage: { endEpoch: 120 } } } })).toEqual({ blobId: BLOB, endEpoch: 120 });
  });

  it("reads a newly created blob (snake_case, as in the published schema)", () => {
    expect(parseStoreResult({ newlyCreated: { blob_object: { blob_id: BLOB, storage: { end_epoch: 99 } } } })).toEqual({ blobId: BLOB, endEpoch: 99 });
  });

  it("reads an already certified blob", () => {
    expect(parseStoreResult({ alreadyCertified: { blobId: BLOB, endEpoch: 77 } })).toEqual({ blobId: BLOB, endEpoch: 77 });
    expect(parseStoreResult({ alreadyCertified: { blob_id: BLOB, end_epoch: 77 } })).toEqual({ blobId: BLOB, endEpoch: 77 });
  });

  it("rejects responses without a well-formed blob id", () => {
    expect(() => parseStoreResult({})).toThrow();
    expect(() => parseStoreResult({ newlyCreated: { blobObject: { blobId: "../../evil" } } })).toThrow();
    expect(() => parseStoreResult({ alreadyCertified: { blobId: 42 } })).toThrow();
    expect(() => parseStoreResult(null)).toThrow();
  });

  it("builds aggregator URLs", () => {
    expect(blobUrl(BLOB)).toBe(`${WALRUS_AGGREGATOR}/v1/blobs/${BLOB}`);
  });
});

describe("metadata JSON", () => {
  it("escapes everything through JSON.stringify", () => {
    const json = buildMetadata({ name: ' Noah "Coin" ', symbol: "NOAH", description: "</script><b>x</b>", image: "https://x/y" });
    expect(JSON.parse(json)).toEqual({ name: 'Noah "Coin"', symbol: "NOAH", description: "</script><b>x</b>", image: "https://x/y" });
  });

  it("limits the description", () => {
    expect(() => buildMetadata({ name: "a", symbol: "A", description: "x".repeat(281), image: "https://x" })).toThrow(/280/);
  });
});

describe("upload flow", () => {
  it("stores the image, then metadata that points at it, as permanent 53-epoch blobs", async () => {
    const calls: Array<{ url: string; type: string; body: unknown }> = [];
    const fake = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, type: (init?.headers as Record<string, string>)["Content-Type"]!, body: init?.body });
      const id = calls.length === 1 ? "IMAGEblob0000000000000000000000" : "METAblob00000000000000000000000";
      return new Response(JSON.stringify({ newlyCreated: { blobObject: { blobId: id, storage: { endEpoch: 150 } } } }), { status: 200 });
    }) as unknown as typeof fetch;

    const steps: string[] = [];
    const result = await uploadTokenMetadata({ bytes: PNG, type: "image/png" }, { name: "Noah", symbol: "NOAH", description: "hi" }, (s) => steps.push(s), fake);

    expect(steps).toEqual(["image", "metadata"]);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(`${WALRUS_PUBLISHER}/v1/blobs?epochs=${STORAGE_EPOCHS}&permanent=true`);
    expect(calls[0]!.type).toBe("image/png");
    expect(calls[1]!.type).toBe("application/json");
    expect(JSON.parse(calls[1]!.body as string).image).toBe(blobUrl("IMAGEblob0000000000000000000000"));
    expect(result.metadataURI).toBe(blobUrl("METAblob00000000000000000000000"));
  });

  it("reuses an uploaded image when only the text changed", async () => {
    const fake = vi.fn(async () => new Response(JSON.stringify({ alreadyCertified: { blobId: "METAblob00000000000000000000000", endEpoch: 1 } }), { status: 200 })) as unknown as typeof fetch;
    const result = await uploadTokenMetadata({ bytes: PNG, type: "image/png" }, { name: "N", symbol: "N", description: "" }, () => {}, fake, { blobId: "IMAGEblob0000000000000000000000" });
    expect(fake).toHaveBeenCalledTimes(1);
    expect(result.imageURL).toBe(blobUrl("IMAGEblob0000000000000000000000"));
  });

  it("reports a failed upload without retrying", async () => {
    const fake = vi.fn(async () => new Response("too big", { status: 413 })) as unknown as typeof fetch;
    await expect(uploadTokenMetadata({ bytes: PNG, type: "image/png" }, { name: "N", symbol: "N", description: "" }, () => {}, fake)).rejects.toThrow(/too large/);
    expect(fake).toHaveBeenCalledTimes(1);
  });
});
