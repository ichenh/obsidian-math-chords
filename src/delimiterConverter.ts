import { scanMarkdownMathRegions } from "./math";
import {
  editableRanges,
  findNonMathProtectedRanges,
  isEscaped,
  mergeRanges,
} from "./markdownProtection";

export interface DelimiterConversion {
  changes: DelimiterChange[];
  displayCount: number;
  inlineCount: number;
}

export interface DelimiterChange {
  from: number;
  to: number;
  text: "$" | "$$";
}

export interface ConversionRange {
  from: number;
  to: number;
}

/**
 * Finds LaTeX math delimiter pairs in editable Markdown text.
 * Bounds apply to complete pairs, while protection is parsed from the full document.
 */
export function findLatexDelimiterConversions(
  markdown: string,
  from = 0,
  to = markdown.length,
): DelimiterConversion {
  return findLatexDelimiterConversionsInRanges(markdown, from < to ? [{ from, to }] : []);
}

function findProtectedRanges(markdown: string): ConversionRange[] {
  const nonMathProtectedRanges = findNonMathProtectedRanges(markdown);
  return mergeRanges([
    ...nonMathProtectedRanges,
    ...scanMarkdownMathRegions(markdown, nonMathProtectedRanges),
  ]);
}

/** Finds conversions independently in every non-empty editor selection. */
export function findLatexDelimiterConversionsInRanges(
  markdown: string,
  ranges: ConversionRange[],
): DelimiterConversion {
  const normalizedRanges = ranges
    .filter((range) => range.from !== range.to)
    .map((range) => ({
      from: Math.max(0, Math.min(range.from, range.to)),
      to: Math.min(markdown.length, Math.max(range.from, range.to)),
    }))
    .filter((range) => range.from < range.to)
    .sort((a, b) => a.from - b.from);
  if (normalizedRanges.length === 0) {
    return { changes: [], displayCount: 0, inlineCount: 0 };
  }

  const protectedRanges = findProtectedRanges(markdown);
  const start = normalizedRanges[0].from;
  const end = normalizedRanges.reduce((max, range) => Math.max(max, range.to), start);
  const pairs: DelimiterChange[] = [];
  for (const chunk of editableRanges(markdown.length, protectedRanges, start, end)) {
    collectPairs(markdown, chunk, pairs);
  }

  // At each opener the farthest end of a selection already started tells us
  // whether a *single* selection contains this pair. Never union selections.
  const changes: DelimiterChange[] = [];
  let selectionIndex = 0;
  let selectionEnd = start;
  let convertedEnd = start;
  let displayCount = 0;
  let inlineCount = 0;
  for (const pair of pairs.sort((a, b) => a.from - b.from)) {
    if (pair.from < convertedEnd) continue;
    while (
      selectionIndex < normalizedRanges.length &&
      normalizedRanges[selectionIndex].from <= pair.from
    ) {
      selectionEnd = Math.max(selectionEnd, normalizedRanges[selectionIndex].to);
      selectionIndex += 1;
    }
    if (pair.to > selectionEnd) continue;

    changes.push(
      { from: pair.from, to: pair.from + 2, text: pair.text },
      { from: pair.to - 2, to: pair.to, text: pair.text },
    );
    convertedEnd = pair.to;
    if (pair.text === "$$") displayCount += 1;
    else inlineCount += 1;
  }
  return { changes, displayCount, inlineCount };
}

/** Converts clipboard text using the Markdown context at one replacement range. */
export function convertPastedLatexDelimiters(
  markdown: string,
  pastedText: string,
  from: number,
  to: number,
): string | null {
  if (!pastedText.includes("\\(") && !pastedText.includes("\\[")) return null;
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  const prospective = markdown.slice(0, start) + pastedText + markdown.slice(end);
  const conversion = findLatexDelimiterConversions(
    prospective,
    start,
    start + pastedText.length,
  );
  if (conversion.changes.length === 0) return null;
  return applyDelimiterChanges(
    pastedText,
    conversion.changes.map((change) => ({
      ...change,
      from: change.from - start,
      to: change.to - start,
    })),
  );
}

export function applyDelimiterChanges(text: string, changes: DelimiterChange[]): string {
  if (changes.length === 0) return text;
  const sorted = [...changes].sort((a, b) => a.from - b.from);
  const parts: string[] = [];
  let cursor = 0;
  for (const change of sorted) {
    parts.push(text.slice(cursor, change.from), change.text);
    cursor = change.to;
  }
  parts.push(text.slice(cursor));
  return parts.join("");
}

/** Scan each editable chunk once, including when many openers have no close. */
function collectPairs(text: string, chunk: ConversionRange, pairs: DelimiterChange[]): void {
  const tokens = /\\[()[\]]|[\r\n]/g;
  const content = text.slice(chunk.from, chunk.to);
  let inline = -1;
  let display = -1;
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(content)) !== null) {
    const at = chunk.from + match.index;
    const token = match[0];
    if (token === "\n" || token === "\r") {
      inline = -1;
      continue;
    }
    if (isEscaped(text, at)) continue;

    if (token === "\\(") inline = at;
    else if (token === "\\[") display = at;
    else if (token === "\\)" && inline >= 0) {
      pairs.push({ from: inline, to: at + 2, text: "$" });
      inline = -1;
    } else if (token === "\\]" && display >= 0) {
      pairs.push({ from: display, to: at + 2, text: "$$" });
      display = -1;
    }
  }
}
