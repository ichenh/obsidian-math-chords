import { parseYaml } from "obsidian";
import { isValidKeySequence } from "./keys";
import { shortcutStorageKey as shortcutSequenceKey } from "./trie";
import { DEFAULT_SHORTCUTS } from "./defaults";
import { defaultShortcutsYaml } from "./shortcutDefaultsYaml";
import type { Shortcut } from "./types";

export interface LoadShortcutsResult {
  shortcuts: Shortcut[];
  source: string;
}

export { shortcutSequenceKey };

/** Keep existing entries; append defaults whose key sequence is not yet present. */
export function mergeShortcuts(
  existing: Shortcut[],
  defaults: Shortcut[],
): { merged: Shortcut[]; added: Shortcut[] } {
  const seen = new Set(existing.map(shortcutSequenceKey));
  const added: Shortcut[] = [];

  for (const shortcut of defaults) {
    const key = shortcutSequenceKey(shortcut);
    if (seen.has(key)) continue;
    seen.add(key);
    added.push(shortcut);
  }

  return { merged: [...existing, ...added], added };
}

export function validateShortcut(raw: unknown): Shortcut | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.keys !== "string" || typeof entry.command !== "string") return null;
  if (!isValidKeySequence(entry.keys)) return null;
  const command = entry.command;
  if (!command.trim()) return null;

  return {
    keys: entry.keys.trim(),
    command,
    name: typeof entry.name === "string" ? entry.name : undefined,
    group: typeof entry.group === "string" ? entry.group : undefined,
  };
}

export function parseShortcutsYaml(yaml: string): Shortcut[] {
  if (yaml.split(/\r?\n/).every((line) => /^\s*(?:#.*)?$/.test(line))) return [];
  const data: unknown = parseYaml(yaml);
  if (!Array.isArray(data)) throw new Error("shortcuts.yaml must contain a YAML array.");

  const seen = new Set<string>();
  return data.map((entry, index) => {
    const shortcut = validateShortcut(entry);
    if (!shortcut) {
      throw new Error(`shortcuts.yaml entry ${index + 1} is invalid.`);
    }
    const sequence = shortcutSequenceKey(shortcut);
    if (seen.has(sequence)) {
      throw new Error(`shortcuts.yaml entry ${index + 1} duplicates key sequence "${sequence}".`);
    }
    seen.add(sequence);
    return shortcut;
  });
}

/** Existing files, even empty catalogs, are authoritative. Only a missing file is seeded. */
export async function loadShortcuts(
  read: () => Promise<string | null>,
  write: (content: string) => Promise<void>,
): Promise<LoadShortcutsResult> {
  const source = await read();
  if (source !== null) return { source, shortcuts: parseShortcutsYaml(source) };

  const seeded = defaultShortcutsYaml();
  await write(seeded);
  return { source: seeded, shortcuts: [...DEFAULT_SHORTCUTS] };
}
