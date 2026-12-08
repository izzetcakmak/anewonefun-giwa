import { describe, expect, it, vi } from "vitest";
import { blobUrl, isWalrusBlobUrl, METADATA_READ_MAX, readWalrusMetadata } from "../src/metadata";

const BLOB = "M4hsZGQ1oCktdzegB6HnI6Mi28S2nqOPHxK-W7_4BUk";
const IMAGE = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc";

const respond = (body: string, ok = true): typeof fetch =>
  vi.fn(async () => new Response(body, { status: ok ? 200 : 404 })) as unknown as typeof fetch;

describe("walrus urls", () => {
  it("accepts only blob urls on the reviewed aggregator", () => {
    expect(isWalrusBlobUrl(blobUrl(BLOB))).toBe(true);
    expect(isWalrusBlobUrl(`https://evil.example/v1/blobs/${BLOB}`)).toBe(false);
    expect(isWalrusBlobUrl(`${blobUrl(BLOB)}/../../x`)).toBe(false);
    expect(isWalrusBlobUrl(blobUrl("short"))).toBe(false);
    expect(isWalrusBlobUrl("ipfs://bafy")).toBe(false);
  });
});

describe("reading metadata back", () => {
  it("returns the description and a walrus image", async () => {
    const fetchImpl = respond(JSON.stringify({ name: "N", symbol: "S", description: "hello", image: blobUrl(IMAGE) }));
    await expect(readWalrusMetadata(blobUrl(BLOB), fetchImpl)).resolves.toEqual({ description: "hello", image: blobUrl(IMAGE) });
    expect(fetchImpl).toHaveBeenCalledWith(blobUrl(BLOB), expect.objectContaining({ credentials: "omit" }));
  });

  it("drops an image hosted anywhere else", async () => {
    const fetchImpl = respond(JSON.stringify({ description: "x", image: "https://tracker.example/pixel.png" }));
    await expect(readWalrusMetadata(blobUrl(BLOB), fetchImpl)).resolves.toEqual({ description: "x", image: "" });
  });

  it("never fetches a uri that is not a walrus blob", async () => {
    const fetchImpl = respond("{}");
    await expect(readWalrusMetadata("https://example.com/meta.json", fetchImpl)).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("treats oversized, broken or missing bodies as no metadata", async () => {
    await expect(readWalrusMetadata(blobUrl(BLOB), respond("x".repeat(METADATA_READ_MAX + 1)))).resolves.toBeUndefined();
    await expect(readWalrusMetadata(blobUrl(BLOB), respond("{not json"))).resolves.toBeUndefined();
    await expect(readWalrusMetadata(blobUrl(BLOB), respond("null"))).resolves.toBeUndefined();
    await expect(readWalrusMetadata(blobUrl(BLOB), respond("{}", false))).resolves.toBeUndefined();
  });
});
