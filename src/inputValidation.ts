import type { MathEnvironment } from "./types";

export function validateMathEnvironment(raw: unknown): MathEnvironment | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  if (typeof entry.name !== "string" || !entry.name.trim()) return null;
  if (typeof entry.begin !== "string" || !entry.begin.trim()) return null;
  if (typeof entry.end !== "string" || !entry.end.trim()) return null;

  return {
    name: entry.name.trim(),
    begin: entry.begin,
    end: entry.end,
  };
}
