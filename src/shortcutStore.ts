import { loadShortcuts, mergeShortcuts, parseShortcutsYaml, validateShortcut } from "./config";
import { DEFAULT_SHORTCUTS } from "./defaults";
import { defaultShortcutsYaml } from "./shortcutDefaultsYaml";
import { appendShortcutsYaml, editShortcutYaml } from "./shortcutYamlEdits";
import {
  resolveShortcutCommands, type ShortcutCompatibility, type ShortcutMode,
} from "./shortcutCompatibility";
import { shortcutStorageKey } from "./trie";
import type { Shortcut } from "./types";

export class ShortcutConflict extends Error {
  constructor(readonly reason: "duplicate" | "stale" | "unsafe" | "backup") {
    super(reason);
  }
}

function sameBinding(entry: Shortcut, other: Shortcut): boolean {
  return entry.keys === other.keys && entry.command === other.command &&
    (entry.name ?? "") === (other.name ?? "") && (entry.group ?? "") === (other.group ?? "");
}

/** Serialize read/modify/write operations across settings windows. Keep source
 * values separate from the commands presented by the compatibility reader. */
export class ShortcutStore {
  private raw = [...DEFAULT_SHORTCUTS];
  private resolved = resolveShortcutCommands(this.raw, null);
  private loadedYaml: string | undefined;
  private pending = Promise.resolve();

  constructor(
    private readonly read: () => Promise<string | null>,
    private readonly write: (content: string) => Promise<void>,
    private readonly saveCompatibility?: (snapshot: ShortcutCompatibility) => Promise<void>,
  ) {}

  get entries(): ReadonlyMap<string, Shortcut> {
    return this.resolved.entries;
  }

  get differences() {
    return this.resolved.differences;
  }

  reload(readCompatibility?: () => ShortcutCompatibility | null): Promise<void> {
    return this.enqueue(async () => {
      // A mode selection queued before this reload may still be writing settings.
      const known = readCompatibility ? readCompatibility() : this.resolved.compatibility;
      this.loadedYaml = undefined;
      const result = await loadShortcuts(this.read, (text) => this.writeIfUnchanged(null, text));
      const next = resolveShortcutCommands(result.shortcuts, known);
      if (JSON.stringify(known) !== JSON.stringify(next.compatibility)) {
        await this.saveCompatibility?.(next.compatibility);
      }
      this.loadedYaml = result.source;
      this.raw = result.shortcuts;
      this.resolved = next;
    });
  }

  selectMode(mode: ShortcutMode): Promise<void> {
    return this.enqueue(async () => {
      if (this.loadedYaml === undefined || await this.read() !== this.loadedYaml) {
        throw new ShortcutConflict("stale");
      }
      const next = resolveShortcutCommands(this.raw, { ...this.resolved.compatibility, mode });
      await this.saveCompatibility?.(next.compatibility);
      this.resolved = next;
    });
  }

  mergeDefaults(): Promise<number> {
    return this.enqueue(async () => {
      const { merged, added } = mergeShortcuts(this.raw, DEFAULT_SHORTCUTS);
      if (added.length) await this.patch(merged, (text) => appendShortcutsYaml(text, added));
      return added.length;
    });
  }

  change(original: Shortcut | null, replacement: Shortcut | null): Promise<void> {
    const entry = validateShortcut(replacement);
    return this.enqueue(async () => {
      if (!entry && (replacement || !original)) throw new Error("Invalid shortcut.");
      const oldKey = original && shortcutStorageKey(original);
      if (oldKey && this.entries.get(oldKey) !== original) throw new ShortcutConflict("stale");
      const key = entry && shortcutStorageKey(entry);
      if (key && key !== oldKey && this.entries.has(key)) throw new ShortcutConflict("duplicate");
      if (!original && entry) {
        await this.patch([...this.raw, entry], (text) => appendShortcutsYaml(text, [entry]));
        return;
      }

      const index = this.raw.findIndex((item) => shortcutStorageKey(item) === oldKey);
      if (index < 0) throw new ShortcutConflict("stale");
      const before = this.raw[index];
      const compatibility = this.resolved.compatibility;
      let nextCompatibility = compatibility;
      if (entry && entry.command === original?.command) {
        // A rename in the dialog must not bake a legacy interpretation into the file.
        entry.command = before.command;
        if (key && key !== oldKey) {
          nextCompatibility = {
            ...compatibility,
            bindings: compatibility.bindings.map((b) => b.key === oldKey ? { ...b, key } : b),
          };
        }
      }
      const next = [...this.raw];
      if (entry) next[index] = entry;
      else next.splice(index, 1);
      await this.patch(next, (text) => editShortcutYaml(text, index, before, entry), nextCompatibility);
    });
  }

  reset(
    backup: (source: string | null) => Promise<string>,
    saveSettings: (snapshot: ShortcutCompatibility) => Promise<void>,
  ): Promise<string> {
    return this.enqueue(async () => {
      const source = await this.read();
      if (this.loadedYaml !== undefined && this.loadedYaml !== source) throw new ShortcutConflict("stale");
      let path: string;
      try {
        path = await backup(source);
      } catch {
        throw new ShortcutConflict("backup");
      }
      const text = defaultShortcutsYaml();
      const raw = parseShortcutsYaml(text);
      const resolved = resolveShortcutCommands(raw, { mode: null, bindings: [] });
      await this.commit(source, text, () => saveSettings(resolved.compatibility));
      this.raw = raw;
      this.resolved = resolved;
      return path;
    });
  }

  private async patch(
    expected: Shortcut[],
    edit: (source: string) => string,
    compatibility = this.resolved.compatibility,
  ): Promise<void> {
    const source = this.loadedYaml;
    if (source === undefined) throw new ShortcutConflict("stale");
    let text: string;
    let parsed: Shortcut[];
    try {
      text = edit(source);
      // Verify every row with Obsidian's own parser, including alias side effects.
      parsed = parseShortcutsYaml(text);
      if (parsed.length !== expected.length || parsed.some((item, i) => !sameBinding(item, expected[i]))) {
        throw new Error("Unexpected YAML change.");
      }
    } catch {
      throw new ShortcutConflict("unsafe");
    }
    const next = resolveShortcutCommands(parsed, compatibility);
    // Keep references to unchanged bindings valid for dialogs in other windows.
    for (const [key, value] of this.entries) {
      const candidate = next.entries.get(key);
      if (candidate && sameBinding(candidate, value)) next.entries.set(key, value);
    }
    const changed = JSON.stringify(this.resolved.compatibility) !== JSON.stringify(next.compatibility);
    await this.commit(source, text, () => changed ? this.saveCompatibility?.(next.compatibility) : undefined);
    this.raw = parsed;
    this.resolved = next;
  }

  private async commit(
    source: string | null,
    text: string,
    persist: () => Promise<void> | undefined,
  ): Promise<void> {
    await this.writeIfUnchanged(source, text);
    try {
      await persist();
    } catch (error) {
      if (source !== null && source !== text) await this.writeIfUnchanged(text, source);
      throw error;
    }
    this.loadedYaml = text;
  }

  private async writeIfUnchanged(expected: string | null, content: string): Promise<void> {
    if (await this.read() !== expected) throw new ShortcutConflict("stale");
    if (expected !== content) await this.write(content);
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
}
