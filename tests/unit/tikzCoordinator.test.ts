import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TikzRenderCoordinator } from "../../src/tikz/coordinator";
import type {
  TikzRenderArtifact,
  TikzRenderBackend,
  TikzRenderState,
} from "../../src/tikz/types";
import type { TikzPersistentCache } from "../../src/tikz/persistentCache";

describe("TikZ render coordinator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setTimeout, clearTimeout });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("debounces each consumer and renders only its latest source", async () => {
    const rendered: string[] = [];
    const backend: TikzRenderBackend = {
      id: "wasm",
      isAvailable: async () => true,
      render: async (source) => {
        rendered.push(source);
        return artifact();
      },
      dispose: () => undefined,
    };
    const coordinator = new TikzRenderCoordinator({
      debounceMs: () => 120,
      selectBackend: async () => backend,
    });
    const firstStates: TikzRenderState[] = [];
    const latestStates: TikzRenderState[] = [];

    coordinator.request(
      "editor-1",
      { source: "first", backend: "wasm", theme: "light" },
      (state) => firstStates.push(state),
    );
    coordinator.request(
      "editor-1",
      { source: "latest", backend: "wasm", theme: "light" },
      (state) => latestStates.push(state),
    );
    await vi.runAllTimersAsync();

    expect(rendered).toEqual(["latest"]);
    expect(firstStates.map((state) => state.phase)).toEqual(["scheduled"]);
    expect(latestStates.map((state) => state.phase)).toEqual([
      "scheduled",
      "rendering",
      "ready",
    ]);
    coordinator.dispose();
  });

  it("can bypass the edit debounce for an initial preview", async () => {
    const render = vi.fn(async () => artifact());
    const backend: TikzRenderBackend = {
      id: "wasm",
      isAvailable: async () => true,
      render,
      dispose: () => undefined,
    };
    const coordinator = new TikzRenderCoordinator({
      debounceMs: () => 500,
      selectBackend: async () => backend,
    });

    coordinator.request(
      "editor-1",
      { source: "initial", backend: "wasm", theme: "light" },
      () => undefined,
      0,
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(render).toHaveBeenCalledOnce();
    coordinator.dispose();
  });

  it("aborts an active stale render before compiling the latest source", async () => {
    const rendered: string[] = [];
    const aborted: string[] = [];
    const backend: TikzRenderBackend = {
      id: "wasm",
      isAvailable: async () => true,
      render: (source, signal) => {
        rendered.push(source);
        if (source === "latest") return Promise.resolve(artifact());
        return new Promise((_, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              aborted.push(source);
              reject(new DOMException("cancelled", "AbortError"));
            },
            { once: true },
          );
        });
      },
      dispose: () => undefined,
    };
    const coordinator = new TikzRenderCoordinator({
      debounceMs: () => 120,
      selectBackend: async () => backend,
    });
    const staleStates: TikzRenderState[] = [];
    const latestStates: TikzRenderState[] = [];

    coordinator.request(
      "editor-1",
      { source: "stale", backend: "wasm", theme: "light" },
      (state) => staleStates.push(state),
    );
    await vi.advanceTimersByTimeAsync(120);
    coordinator.request(
      "editor-1",
      { source: "latest", backend: "wasm", theme: "light" },
      (state) => latestStates.push(state),
    );
    await vi.advanceTimersByTimeAsync(119);
    expect(rendered).toEqual(["stale"]);
    await vi.runAllTimersAsync();

    expect(rendered).toEqual(["stale", "latest"]);
    expect(aborted).toEqual(["stale"]);
    expect(staleStates.map((state) => state.phase)).toEqual([
      "scheduled",
      "rendering",
    ]);
    expect(latestStates.map((state) => state.phase)).toEqual([
      "scheduled",
      "rendering",
      "ready",
    ]);
    coordinator.dispose();
  });

  it.each(["scheduled", "rendering"] as const)(
    "keeps the latest %s request when an older subscription is cancelled",
    async (phase) => {
      const result = deferred<TikzRenderArtifact>();
      const render = vi.fn((_source: string, _signal?: AbortSignal) => result.promise);
      const backend: TikzRenderBackend = {
        id: "wasm",
        isAvailable: async () => true,
        render,
        dispose: () => undefined,
      };
      const coordinator = new TikzRenderCoordinator({
        debounceMs: () => 120,
        selectBackend: async () => backend,
      });
      const latestStates: TikzRenderState[] = [];
      const old = coordinator.request(
        "editor-1",
        { source: "old", backend: "wasm", theme: "light" },
        () => undefined,
      );
      coordinator.request(
        "editor-1",
        { source: "latest", backend: "wasm", theme: "light" },
        (state) => latestStates.push(state),
        phase === "rendering" ? 0 : 120,
      );
      await vi.advanceTimersByTimeAsync(0);

      old.cancel();
      await vi.runAllTimersAsync();

      expect(render).toHaveBeenCalledOnce();
      expect(render.mock.calls[0]?.[0]).toBe("latest");
      expect(render.mock.calls[0]?.[1]?.aborted).toBe(false);
      result.resolve(artifact());
      await vi.runAllTimersAsync();
      expect(latestStates.at(-1)?.phase).toBe("ready");
      coordinator.dispose();
    },
  );

  it.each(["backend selection", "persistent cache lookup"] as const)(
    "skips superseded compilation after awaiting %s",
    async (stage) => {
      const gate = deferred<void>();
      const render = vi.fn(async () => artifact());
      const backend: TikzRenderBackend = {
        id: "wasm",
        isAvailable: async () => true,
        render,
        dispose: () => undefined,
      };
      const persistentCache: TikzPersistentCache = {
        get: vi.fn(async () => {
          if (stage === "persistent cache lookup") await gate.promise;
          return undefined;
        }),
        set: vi.fn(async () => undefined),
        clear: vi.fn(async () => undefined),
        close: vi.fn(),
      };
      const coordinator = new TikzRenderCoordinator({
        debounceMs: () => 0,
        selectBackend: async () => {
          if (stage === "backend selection") await gate.promise;
          return backend;
        },
        persistentCache,
      });
      const staleStates: TikzRenderState[] = [];
      const latestStates: TikzRenderState[] = [];
      coordinator.request(
        "editor-1",
        { source: "stale", backend: "wasm", theme: "light" },
        (state) => staleStates.push(state),
      );
      await vi.runAllTimersAsync();
      coordinator.request(
        "editor-1",
        { source: "latest", backend: "wasm", theme: "light" },
        (state) => latestStates.push(state),
      );

      gate.resolve();
      await vi.runAllTimersAsync();

      expect(render).toHaveBeenCalledOnce();
      expect(render).toHaveBeenCalledWith("latest", expect.any(AbortSignal));
      expect(staleStates.map((state) => state.phase)).toEqual(["scheduled"]);
      expect(latestStates.at(-1)?.phase).toBe("ready");
      coordinator.dispose();
    },
  );

  it("removes stale queue slots and ignores results returned after cancellation", async () => {
    const gate = deferred<TikzRenderArtifact>();
    const render = vi.fn((source: string) =>
      source === "busy" ? gate.promise : Promise.resolve(artifact()),
    );
    const set = vi.fn(async () => undefined);
    const coordinator = new TikzRenderCoordinator({
      debounceMs: () => 120,
      selectBackend: async () => ({
        id: "wasm", isAvailable: async () => true, render, dispose: vi.fn(),
      }),
      persistentCache: { get: async () => undefined, set, clear: vi.fn(), close: vi.fn() },
    });
    const request = { source: "busy", backend: "wasm", theme: "light" } as const;
    const busy = coordinator.request("a", request, vi.fn(), 0);
    await vi.advanceTimersByTimeAsync(0);
    coordinator.request("b", { ...request, source: "old" }, vi.fn(), 0);
    coordinator.request("b", { ...request, source: "new" }, vi.fn());
    busy.cancel();
    gate.resolve(artifact());
    await vi.advanceTimersByTimeAsync(119);

    expect(render).toHaveBeenCalledOnce();
    expect(set).not.toHaveBeenCalled();
    expect(coordinator.getDiagnostics()).toMatchObject({
      queuedRenders: 0, memoryCacheEntries: 0, lastRender: null,
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(render).toHaveBeenLastCalledWith("new", expect.any(AbortSignal));
    expect(set).toHaveBeenCalledOnce();
    coordinator.dispose();
  });

  it("keeps rendering and draining the queue when storage fails", async () => {
    const storageFailure = async (): Promise<never> => {
      throw new Error("IndexedDB unavailable");
    };
    const coordinator = new TikzRenderCoordinator({
      debounceMs: () => 0,
      selectBackend: async () => ({
        id: "wasm", isAvailable: async () => true, render: async () => artifact(), dispose: vi.fn(),
      }),
      persistentCache: {
        get: storageFailure, set: storageFailure, clear: vi.fn(), close: vi.fn(),
      },
    });
    const completed: string[] = [];
    for (const source of ["one", "two"]) {
      coordinator.request(source, { source, backend: "wasm", theme: "light" }, (state) => {
        if (state.phase === "ready") completed.push(source);
      });
    }
    await vi.runAllTimersAsync();
    expect(completed).toEqual(["one", "two"]);
    coordinator.dispose();
  });

  it("reports backend selection failures in diagnostics", async () => {
    const coordinator = new TikzRenderCoordinator({
      debounceMs: () => 0,
      selectBackend: async () => { throw new Error("No local engine"); },
    });
    const listener = vi.fn();
    coordinator.request("a", { source: "x", backend: "native", theme: "light" }, listener);
    await vi.runAllTimersAsync();
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ phase: "error" }));
    expect(coordinator.getDiagnostics().lastRender).toEqual({
      phase: "error", message: "No local engine",
    });
    coordinator.dispose();
  });

  it("restores persistent artifacts without invoking the backend", async () => {
    const persistentArtifact = artifact();
    const clearPersistentCache = vi.fn(async () => undefined);
    const closePersistentCache = vi.fn();
    const persistentCache: TikzPersistentCache = {
      get: vi.fn(async () => persistentArtifact),
      set: vi.fn(async () => undefined),
      clear: clearPersistentCache,
      close: closePersistentCache,
    };
    const render = vi.fn(async () => artifact());
    const backend: TikzRenderBackend = {
      id: "wasm",
      isAvailable: async () => true,
      render,
      dispose: () => undefined,
    };
    const coordinator = new TikzRenderCoordinator({
      debounceMs: () => 0,
      selectBackend: async () => backend,
      persistentCache,
    });
    const states: TikzRenderState[] = [];

    coordinator.request(
      "markdown-1",
      { source: "cached", backend: "wasm", theme: "light" },
      (state) => states.push(state),
    );
    await vi.runAllTimersAsync();

    expect(render).not.toHaveBeenCalled();
    expect(states.at(-1)).toMatchObject({
      phase: "ready",
      artifact: persistentArtifact,
      cached: true,
    });
    expect(coordinator.getDiagnostics()).toMatchObject({
      activeRenders: 0,
      queuedRenders: 0,
      memoryCacheEntries: 1,
      memoryCacheBytes: 1,
      lastRender: {
        phase: "ready",
        backend: "wasm",
        cached: true,
      },
    });
    coordinator.restart();
    expect(coordinator.getDiagnostics().lastRender).toBeNull();
    await coordinator.clearCache();
    expect(clearPersistentCache).toHaveBeenCalledOnce();
    coordinator.dispose();
    expect(closePersistentCache).toHaveBeenCalledOnce();
  });
});

function artifact(): TikzRenderArtifact {
  return {
    bytes: new Uint8Array([1]),
    mediaType: "application/pdf",
    backend: "wasm",
    durationMs: 1,
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}
