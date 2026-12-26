import { TikzRenderCache } from "./cache";
import { hashTikzRenderInput } from "./hash";
import type { TikzPersistentCache } from "./persistentCache";
import {
  CHORD_TIKZ_ENGINE_VERSION,
  CHORD_TIKZ_WASM_SHA256,
} from "./wasm/generatedChordTikzAssets";
import type {
  TikzRenderArtifact,
  TikzRenderBackend,
  TikzRenderRequest,
  TikzRenderState,
  TikzRenderSubscription,
} from "./types";

interface PendingRequest {
  request: TikzRenderRequest;
  listener: (state: TikzRenderState) => void;
}

export interface TikzRenderCoordinatorOptions {
  debounceMs: () => number;
  selectBackend: (request: TikzRenderRequest) => Promise<TikzRenderBackend>;
  persistentCache?: TikzPersistentCache;
}

export interface TikzCoordinatorDiagnostics {
  activeRenders: number;
  queuedRenders: number;
  memoryCacheEntries: number;
  memoryCacheBytes: number;
  lastRender:
    | {
        phase: "ready";
        backend: string;
        durationMs: number;
        cached: boolean;
      }
    | {
        phase: "error";
        message: string;
      }
    | null;
}

const TIKZ_RENDER_CACHE_VERSION = [
  "render-v2",
  CHORD_TIKZ_ENGINE_VERSION,
  CHORD_TIKZ_WASM_SHA256,
].join(":");

function renderCacheKey(
  request: TikzRenderRequest,
  backend: TikzRenderBackend["id"],
): string {
  return hashTikzRenderInput(
    `${TIKZ_RENDER_CACHE_VERSION}\0${backend}\0${request.theme}\0${request.fontSignature ?? ""}\0${request.source}`,
  );
}

export class TikzRenderCoordinator {
  private readonly cache = new TikzRenderCache();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly timers = new Map<string, number>();
  private readonly queuedKeys = new Set<string>();
  private readonly activeControllers = new Map<string, AbortController>();
  private rendering = false;
  private disposed = false;
  private lastRender: TikzCoordinatorDiagnostics["lastRender"] = null;

  constructor(private readonly options: TikzRenderCoordinatorOptions) {}

  request(
    consumerKey: string,
    request: TikzRenderRequest,
    listener: (state: TikzRenderState) => void,
    delayMs?: number,
  ): TikzRenderSubscription {
    if (this.disposed) return { cancel: () => undefined };
    const previous = this.pending.get(consumerKey);
    if (previous) this.cancelRequest(consumerKey, previous);
    const pending: PendingRequest = { request, listener };
    this.pending.set(consumerKey, pending);
    listener({ phase: "scheduled" });

    const delay = Math.max(0, delayMs ?? this.options.debounceMs());
    if (delay === 0) {
      this.enqueueLatest(consumerKey);
      return {
        cancel: () => this.cancelRequest(consumerKey, pending),
      };
    }
    const timer = window.setTimeout(() => {
      this.timers.delete(consumerKey);
      this.enqueueLatest(consumerKey);
    }, delay);
    this.timers.set(consumerKey, timer);

    return {
      cancel: () => this.cancelRequest(consumerKey, pending),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.cancelAll();
    this.cache.clear();
    this.options.persistentCache?.close();
  }

  restart(): void {
    this.cancelAll();
    this.lastRender = null;
  }

  getDiagnostics(): TikzCoordinatorDiagnostics {
    const cache = this.cache.getStats();
    return {
      activeRenders: this.activeControllers.size,
      queuedRenders: this.queuedKeys.size,
      memoryCacheEntries: cache.entries,
      memoryCacheBytes: cache.bytes,
      lastRender: this.lastRender,
    };
  }

  private cancelAll(): void {
    for (const timer of this.timers.values()) window.clearTimeout(timer);
    this.timers.clear();
    this.pending.clear();
    for (const controller of this.activeControllers.values()) controller.abort();
    this.activeControllers.clear();
    this.queuedKeys.clear();
  }

  private cancelRequest(
    consumerKey: string,
    pending: PendingRequest,
  ): void {
    if (this.pending.get(consumerKey) !== pending) return;
    this.activeControllers.get(consumerKey)?.abort();
    this.pending.delete(consumerKey);
    this.queuedKeys.delete(consumerKey);
    const currentTimer = this.timers.get(consumerKey);
    if (currentTimer !== undefined) {
      window.clearTimeout(currentTimer);
      this.timers.delete(consumerKey);
    }
  }

  async clearCache(): Promise<void> {
    this.cache.clear();
    await this.options.persistentCache?.clear();
  }

  private enqueueLatest(consumerKey: string): void {
    if (this.disposed || !this.pending.has(consumerKey)) return;
    this.queuedKeys.add(consumerKey);
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.rendering || this.disposed) return;
    this.rendering = true;
    try {
      // Iteration also visits requests enqueued while awaiting a render. Only
      // the replacement's own timer may add its key back to this queue.
      for (const consumerKey of this.queuedKeys) {
        this.queuedKeys.delete(consumerKey);
        const pending = this.pending.get(consumerKey);
        if (!pending) continue;
        try {
          await this.renderOne(consumerKey, pending);
        } catch (error) {
          if (!this.isCurrent(consumerKey, pending)) continue;
          const failure = error instanceof Error ? error : new Error(String(error));
          this.lastRender = { phase: "error", message: failure.message };
          pending.listener({ phase: "error", error: failure });
        } finally {
          if (this.isCurrent(consumerKey, pending)) this.pending.delete(consumerKey);
        }
      }
    } finally {
      this.rendering = false;
    }
  }

  private async renderOne(
    consumerKey: string,
    pending: PendingRequest,
  ): Promise<void> {
    const backend = await this.options.selectBackend(pending.request);
    if (!this.isCurrent(consumerKey, pending)) return;
    const cacheKey = renderCacheKey(pending.request, backend.id);
    const cached = this.cache.get(cacheKey);
    if (cached) {
      this.publishReady(pending, cached, true);
      return;
    }
    // IndexedDB can become unavailable during a render (e.g. a closing
    // window). A cache miss must still let this block and the queue finish.
    const persisted = await this.options.persistentCache
      ?.get(cacheKey)
      .catch(() => undefined);
    if (!this.isCurrent(consumerKey, pending)) return;
    if (persisted) {
      this.cache.set(cacheKey, persisted);
      this.publishReady(pending, persisted, true);
      return;
    }

    pending.listener({ phase: "rendering" });
    if (!this.isCurrent(consumerKey, pending)) return;
    const controller = new AbortController();
    this.activeControllers.set(consumerKey, controller);
    try {
      const artifact = await backend.render(
        pending.request.source,
        controller.signal,
      );
      if (!this.isCurrent(consumerKey, pending)) return;
      const artifactCacheKey =
        artifact.backend === backend.id
          ? cacheKey
          : renderCacheKey(pending.request, artifact.backend);
      this.cache.set(artifactCacheKey, artifact);
      void this.options.persistentCache
        ?.set(artifactCacheKey, artifact)
        .catch(() => undefined);
      this.publishReady(pending, artifact, false);
    } finally {
      if (this.activeControllers.get(consumerKey) === controller) {
        this.activeControllers.delete(consumerKey);
      }
    }
  }

  private publishReady(
    pending: PendingRequest,
    artifact: TikzRenderArtifact,
    cached: boolean,
  ): void {
    this.lastRender = {
      phase: "ready",
      backend: artifact.backend,
      durationMs: artifact.durationMs,
      cached,
    };
    pending.listener({ phase: "ready", artifact, cached });
  }

  private isCurrent(consumerKey: string, pending: PendingRequest): boolean {
    return this.pending.get(consumerKey) === pending;
  }
}
