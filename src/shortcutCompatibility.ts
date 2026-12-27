import { shortcutStorageKey } from "./trie";
import type { Shortcut } from "./types";

export type ShortcutMode = "latex" | "0.5.16" | "0.5.17";

export interface ShortcutCompatibility {
  mode: ShortcutMode | null;
  // Only bindings present at upgrade can ever opt into legacy interpretation.
  bindings: { key: string; literal: string }[];
}

export interface ShortcutDifference {
  keys: string;
  literal: string;
  legacy: string;
  current: string;
}

export function readShortcutCompatibility(value: unknown): ShortcutCompatibility | null {
  if (!value || typeof value !== "object") return null;
  const { mode, bindings } = value as Record<string, unknown>;
  if (!Array.isArray(bindings)) return null;
  const valid: ShortcutCompatibility["bindings"] = [];
  for (const item of bindings as unknown[]) {
    if (!item || typeof item !== "object") continue;
    const { key, literal } = item as Record<string, unknown>;
    if (typeof key === "string" && typeof literal === "string") valid.push({ key, literal });
  }
  return {
    mode: mode === "0.5.16" || mode === "0.5.17" || mode === "latex" ? mode : null,
    bindings: valid,
  };
}

// Historical readers are isolated here. Never use them to prepare text for YAML.
function legacyCommand(command: string): string {
  return command.replace(/\\{2,}/g, (run: string, at: number) =>
    /[a-zA-Z{}[\]().|&%#^_~]/.test(command.charAt(at + run.length)) ? "\\" : run,
  );
}

function previousCommand(command: string): string {
  if (!/^\s*\\\\[a-zA-Z{}().|&%#^_~]/.test(command)) return command;
  if (command.match(/\\+/g)?.some((run) => run.length % 2 !== 0)) return command;
  return command.replace(/\\\\/g, "\\");
}

/** A null snapshot means an upgrade, an empty binding list means literal LaTeX. */
export function resolveShortcutCommands(
  shortcuts: Shortcut[],
  saved: ShortcutCompatibility | null,
) {
  const known = saved && new Map(saved.bindings.map(({ key, literal }) => [key, literal]));
  const compatibility: ShortcutCompatibility = { mode: saved?.mode ?? null, bindings: [] };
  const differences: ShortcutDifference[] = [];
  const entries = new Map<string, Shortcut>();
  for (const shortcut of shortcuts) {
    const key = shortcutStorageKey(shortcut);
    const literal = shortcut.command;
    entries.set(key, shortcut);
    if (known && known.get(key) !== literal) continue;
    const legacy = legacyCommand(literal);
    const current = previousCommand(literal);
    if (legacy === literal && current === literal) continue;
    compatibility.bindings.push({ key, literal });
    differences.push({ keys: shortcut.keys, literal, legacy, current });
    if (compatibility.mode === "0.5.16") entries.set(key, { ...shortcut, command: legacy });
    if (compatibility.mode === "0.5.17") entries.set(key, { ...shortcut, command: current });
  }
  return { entries, differences, compatibility };
}
