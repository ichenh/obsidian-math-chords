import { afterEach, describe, expect, it, vi } from "vitest";
import { IndexedDbTikzCache } from "../../src/tikz/persistentCache";

describe("TikZ persistent cache lifecycle", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(["blocked", "closed"])("releases a late connection after being %s", async (state) => {
    const request = {
      result: { close: vi.fn() },
      onblocked: vi.fn(),
      onsuccess: vi.fn(),
    };
    vi.stubGlobal("indexedDB", { open: () => request });
    const cache = new IndexedDbTikzCache("test");
    const pending = cache.get("key");
    if (state === "blocked") request.onblocked();
    else cache.close();
    request.onsuccess();
    await expect(pending).resolves.toBeUndefined();
    expect(request.result.close).toHaveBeenCalledOnce();
  });

  it("falls back to memory when opening IndexedDB throws", async () => {
    vi.stubGlobal("indexedDB", { open: () => { throw new Error("Storage unavailable"); } });
    const cache = new IndexedDbTikzCache("test");
    await expect(cache.get("key")).resolves.toBeUndefined();
    cache.close();
  });

  it("drops legacy native logs when updating access metadata", async () => {
    const record = {
      key: "a", size: 1, bytes: new ArrayBuffer(1), log: "source excerpt",
      mediaType: "application/pdf", backend: "native", durationMs: 1,
    };
    const read = { result: record, onsuccess: vi.fn() };
    const put = vi.fn();
    const transaction = {
      objectStore: () => ({
        get: () => {
          queueMicrotask(() => {
            read.onsuccess();
            transaction.oncomplete();
          });
          return read;
        },
        put,
      }),
      oncomplete: vi.fn(),
    };
    const request = {
      result: { transaction: () => transaction, close: vi.fn() },
      onsuccess: vi.fn(),
    };
    vi.stubGlobal("indexedDB", { open: () => request });
    const cache = new IndexedDbTikzCache("test");
    const pending = cache.get("a");
    request.onsuccess();
    await expect(pending).resolves.not.toHaveProperty("log");
    expect(put.mock.calls[0][0]).not.toHaveProperty("log");
    cache.close();
  });
});
