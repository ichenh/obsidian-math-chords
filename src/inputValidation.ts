import type { MathEnvironment } from "./types";

/** Accept pasted, double-escaped commands without collapsing TeX row separators. */
export function normalizeCommand(command: string): string {
  if (!/^\s*\\\\[a-zA-Z{}().|&%#^_~]/.test(command)) return command;
  const runs = command.match(/\\+/g);
  if (runs?.some((run) => run.length % 2 !== 0)) return command;
  return command.replace(/\\\\/g, "\\");
}

export function validateMathEnvironment(raw: unknown): MathEnvironment | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.name !== "string" || !entry.name.trim()) return null;
  if (typeof entry.begin !== "string" || !entry.begin.trim()) return null;
  if (typeof entry.end !== "string" || !entry.end.trim()) return null;

  return {
    name: entry.name.trim(),
    begin: normalizeCommand(entry.begin),
    end: normalizeCommand(entry.end),
  };
}
