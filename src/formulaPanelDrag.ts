import { validateMathEnvironment } from "./inputValidation";
import { isValidKeySequence } from "./keys";
import type { MathEnvironment, Shortcut } from "./types";

export const FORMULA_PANEL_INSERT_MIME =
  "application/x-math-chords-formula-panel-insert";

export type FormulaPanelDragPayload =
  | { kind: "shortcut"; shortcut: Shortcut }
  | { kind: "environment"; environment: MathEnvironment }
  | { kind: "template"; id?: string; content: string };

export function encodeFormulaPanelDragPayload(
  payload: FormulaPanelDragPayload,
): string {
  return JSON.stringify(payload);
}

export function readFormulaPanelDrop(event: DragEvent): FormulaPanelDragPayload | null {
  const transfer = event.dataTransfer;
  if (event.defaultPrevented || !transfer?.types.includes(FORMULA_PANEL_INSERT_MIME)) return null;
  return decodeFormulaPanelDragPayload(transfer.getData(FORMULA_PANEL_INSERT_MIME));
}

export function decodeFormulaPanelDragPayload(
  encoded: string,
): FormulaPanelDragPayload | null {
  if (!encoded) return null;
  let value: unknown;
  try {
    value = JSON.parse(encoded);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;

  if (record.kind === "template") {
    if (typeof record.content !== "string") return null;
    if (record.id !== undefined && typeof record.id !== "string") return null;
    return {
      kind: "template",
      ...(typeof record.id === "string" ? { id: record.id } : {}),
      content: record.content,
    };
  }

  if (record.kind === "shortcut" && isRecord(record.shortcut)) {
    const shortcut = record.shortcut;
    if (
      typeof shortcut.keys !== "string" || !isValidKeySequence(shortcut.keys) ||
      typeof shortcut.command !== "string" || !shortcut.command.trim()
    ) {
      return null;
    }
    if (shortcut.name !== undefined && typeof shortcut.name !== "string") return null;
    if (shortcut.group !== undefined && typeof shortcut.group !== "string") return null;
    return {
      kind: "shortcut",
      shortcut: {
        keys: shortcut.keys,
        command: shortcut.command,
        ...(typeof shortcut.name === "string" ? { name: shortcut.name } : {}),
        ...(typeof shortcut.group === "string" ? { group: shortcut.group } : {}),
      },
    };
  }

  if (record.kind === "environment") {
    const environment = validateMathEnvironment(record.environment);
    return environment ? { kind: "environment", environment } : null;
  }

  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
