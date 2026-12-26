import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChordTikzWasmBackend } from "../../src/tikz/backends/chordTikzWasmBackend";
import { MATH_CHORDS_TIKZ_PROTOCOL_VERSION } from "../../src/tikz/tikzEngineManifest";

class TestWorker extends EventTarget {
  static instances: TestWorker[] = [];
  readonly terminate = vi.fn();
  readonly postMessage = vi.fn((message: { type: string; requestId?: number }) => {
    if (message.type === "compile") {
      this.dispatchEvent(new MessageEvent("message", {
        data: { type: "result", requestId: message.requestId, svg: new Uint8Array([1]) },
      }));
    }
  });

  constructor() {
    super();
    TestWorker.instances.push(this);
  }

  ready(): void {
    this.dispatchEvent(new MessageEvent("message", {
      data: { type: "ready", protocolVersion: MATH_CHORDS_TIKZ_PROTOCOL_VERSION },
    }));
  }
}

describe("TikZ WASM worker lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    vi.stubGlobal("Worker", TestWorker);
    TestWorker.instances = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("shares initialization and skips requests aborted before the worker is ready", async () => {
    const backend = new ChordTikzWasmBackend();
    const controller = new AbortController();
    const stale = backend.render("old", controller.signal);
    const latest = backend.render("new");
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    const [worker] = TestWorker.instances;
    expect(worker.postMessage).toHaveBeenCalledOnce();
    worker.ready();
    await expect(stale).rejects.toMatchObject({ name: "AbortError" });
    await expect(latest).resolves.toMatchObject({ backend: "wasm" });
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    expect(worker.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ source: "new" }));
    backend.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases initialization immediately on disposal and isolates the replacement worker", async () => {
    const backend = new ChordTikzWasmBackend();
    const stale = backend.render("old");
    backend.dispose();
    expect(vi.getTimerCount()).toBe(0);
    const latest = backend.render("new");
    const [first, second] = TestWorker.instances;
    first.ready();
    await expect(stale).rejects.toMatchObject({ name: "AbortError" });
    expect(first.terminate).toHaveBeenCalledOnce();
    expect(second.terminate).not.toHaveBeenCalled();
    second.ready();
    await expect(latest).resolves.toMatchObject({ backend: "wasm" });
    backend.dispose();
  });
});
