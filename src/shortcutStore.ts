import { loadShortcuts, mergeShortcuts, saveShortcuts, validateShortcut } from "./config";
import { DEFAULT_SHORTCUTS } from "./defaults";
import { shortcutStorageKey } from "./trie";
import type { Shortcut } from "./types";

export class ShortcutConflict extends Error {
  constructor(readonly reason: "duplicate" | "stale") {
    super(reason);
  }
}

function indexShortcuts(entries: Shortcut[]): Map<string, Shortcut> {
  return new Map(entries.map((entry) => [shortcutStorageKey(entry), entry]));
}

/** Serialize the whole read/modify/write, including Reload, across settings windows. */
export class ShortcutStore {
  private current = indexShortcuts(DEFAULT_SHORTCUTS);
  private loadedYaml: string | null | undefined;
  private pending = Promise.resolve();

  constructor(
    private readonly read: () => Promise<string | null>,
    private readonly write: (content: string) => Promise<void>,
  ) {}

  get entries(): ReadonlyMap<string, Shortcut> {
    return this.current;
  }

  reload(): Promise<number> {
    return this.enqueue(async () => {
      this.loadedYaml = undefined;
      const source = await this.read();
      let loaded = source;
      const result = await loadShortcuts(
        async () => source,
        async (content) => {
          await this.writeIfUnchanged(source, content);
          loaded = content;
        },
      );
      this.loadedYaml = loaded;
      this.current = indexShortcuts(result.shortcuts);
      return result.mergedCount;
    });
  }

  mergeDefaults(): Promise<number> {
    return this.enqueue(async () => {
      const { merged, added } = mergeShortcuts([...this.current.values()], DEFAULT_SHORTCUTS);
      if (added.length) await this.save(indexShortcuts(merged));
      return added.length;
    });
  }

  change(original: Shortcut | null, replacement: Shortcut | null): Promise<void> {
    const entry = validateShortcut(replacement);
    return this.enqueue(async () => {
      if (!entry && (replacement || !original)) throw new Error("Invalid shortcut.");
      const previousKey = original && shortcutStorageKey(original);
      if (previousKey && this.current.get(previousKey) !== original) {
        throw new ShortcutConflict("stale");
      }
      const next = new Map(this.current);
      const key = entry && shortcutStorageKey(entry);
      if (previousKey && previousKey !== key) next.delete(previousKey);
      if (entry && key) {
        if (key !== previousKey && next.has(key)) throw new ShortcutConflict("duplicate");
        next.set(key, entry);
      }
      await this.save(next);
    });
  }

  private async save(next: Map<string, Shortcut>): Promise<void> {
    await saveShortcuts(async (content) => {
      await this.writeIfUnchanged(this.loadedYaml, content);
      this.loadedYaml = content;
    }, [...next.values()]);
    this.current = next;
  }

  private async writeIfUnchanged(expected: string | null | undefined, content: string): Promise<void> {
    // Undefined means loading failed. Never replace unreadable YAML with the fallback defaults.
    if (expected === undefined || (await this.read()) !== expected) {
      throw new ShortcutConflict("stale");
    }
    await this.write(content);
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
}
