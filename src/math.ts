import type { MathRegion } from "./types";
import {
  editableRanges,
  findNonMathProtectedRanges,
  isEscaped,
  type TextRange,
} from "./markdownProtection";

export const MAX_DOC_LENGTH = 100_000;

function isExactDollarRun(text: string, index: number, length: 1 | 2): boolean {
  if (text.slice(index, index + length) !== "$".repeat(length)) return false;
  return text[index - 1] !== "$" && text[index + length] !== "$";
}

function findDisplayClose(text: string, from: number, to: number): number {
  for (let i = from; i + 1 < to; i += 1) {
    if (text[i] === "$" && isExactDollarRun(text, i, 2) && !isEscaped(text, i)) return i;
  }
  return -1;
}

interface MarkdownMathIndex {
  regions: MathRegion[];
  hasUnclosedDisplay: boolean;
  protectedRanges: TextRange[];
}

let cachedMathIndex: { text: string; index: MarkdownMathIndex } | null = null;

/** A new opener supersedes an unmatched one, e.g. the price before "$x$". */
function scanMathChunk(
  text: string,
  from: number,
  to: number,
  regions?: MathRegion[],
): { hasUnclosedDisplay: boolean; hasUnclosedInline: boolean } {
  let inlineOpen = -1;
  let hasUnclosedDisplay = false;
  for (let cursor = from; cursor < to; cursor += 1) {
    const ch = text[cursor];
    if (ch === "\n" || ch === "\r") inlineOpen = -1;
    if (ch !== "$" || isEscaped(text, cursor)) continue;

    if (cursor + 2 <= to && isExactDollarRun(text, cursor, 2)) {
      const close = findDisplayClose(text, cursor + 2, to);
      if (close >= 0) {
        regions?.push({ from: cursor, to: close + 2, kind: "display" });
        cursor = close + 1;
        inlineOpen = -1;
      } else {
        hasUnclosedDisplay = true;
        cursor += 1;
      }
      continue;
    }

    if (!isExactDollarRun(text, cursor, 1)) continue;
    if (inlineOpen >= 0 && !/\s/.test(text[cursor - 1])) {
      regions?.push({ from: inlineOpen, to: cursor + 1, kind: "inline" });
      inlineOpen = -1;
    } else if (cursor + 1 < to && !/\s/.test(text[cursor + 1])) {
      inlineOpen = cursor;
    }
  }
  return { hasUnclosedDisplay, hasUnclosedInline: inlineOpen >= 0 };
}

function buildMarkdownMathIndex(
  text: string,
  protectedRanges: TextRange[],
): MarkdownMathIndex {
  const regions: MathRegion[] = [];
  let hasUnclosedDisplay = false;

  for (const range of editableRanges(text.length, protectedRanges)) {
    const chunk = scanMathChunk(text, range.from, range.to, regions);
    hasUnclosedDisplay ||= chunk.hasUnclosedDisplay;
  }

  return { regions, protectedRanges, hasUnclosedDisplay };
}

function getMarkdownMathIndex(text: string): MarkdownMathIndex {
  if (cachedMathIndex?.text === text) return cachedMathIndex.index;
  const protectedRanges = findNonMathProtectedRanges(text);
  const index = buildMarkdownMathIndex(text, protectedRanges);
  cachedMathIndex = { text, index };
  return index;
}

/** All matched Markdown math regions outside Markdown code/frontmatter regions. */
export function scanMarkdownMathRegions(
  text: string,
  protectedRanges?: TextRange[],
): MathRegion[] {
  const index = protectedRanges
    ? buildMarkdownMathIndex(text, protectedRanges)
    : getMarkdownMathIndex(text);
  return [...index.regions];
}

export function findMathRegionAt(text: string, offset: number): MathRegion | null {
  if (text.length > MAX_DOC_LENGTH) return null;
  return findMathRegionAtForEdit(text, offset);
}

/** Full scan for explicit user actions where a false "outside math" result could corrupt text. */
export function findMathRegionAtForEdit(text: string, offset: number): MathRegion | null {
  if (offset < 0 || offset > text.length) return null;
  return (
    getMarkdownMathIndex(text).regions.find(
      (region) => {
        const bounds = getMathContentBounds(region);
        return offset >= bounds.from && offset <= bounds.to;
      },
    ) ?? findEmptyInlinePlaceholderAtForEdit(text, offset)
  );
}

/**
 * Recognizes the transient `$|$` placeholder created by the inline-math command.
 * The Markdown scanner necessarily reads the same `$$` text as an unclosed display
 * opener, so toggle commands need this caret-specific representation.
 */
export function findEmptyInlinePlaceholderAtForEdit(
  text: string,
  offset: number,
): MathRegion | null {
  const from = offset - 1;
  const to = offset + 1;
  if (
    from < 0 ||
    to > text.length ||
    text[from] !== "$" ||
    text[offset] !== "$" ||
    text[from - 1] === "$" ||
    isEscaped(text, from) ||
    text[to] === "$"
  ) {
    return null;
  }

  const index = getMarkdownMathIndex(text);
  if (
    index.protectedRanges.some((range) => from < range.to && to > range.from) ||
    index.regions.some(
      (region) =>
        region.kind === "display" && (region.from === from || region.to === to),
    )
  ) {
    return null;
  }

  return { from, to, kind: "inline" };
}

export function isInMath(text: string, offset: number): boolean {
  return findMathRegionAt(text, offset) !== null;
}

/** True when a valid inline opener before offset has no same-line close. */
export function hasUnclosedInlineMathBefore(text: string, offset: number): boolean {
  if (offset <= 0) return false;
  const end = Math.min(offset, text.length);
  const protectedRanges = getMarkdownMathIndex(text).protectedRanges;

  // Neither a line break nor a protected region can be part of inline math.
  let from = 0;
  for (const range of protectedRanges) {
    if (range.from >= end) break;
    if (range.to >= end) return false;
    from = range.to;
  }
  const chunk = scanMathChunk(text, from, end);
  return !chunk.hasUnclosedDisplay && chunk.hasUnclosedInline;
}

function touchesInlineMathClose(text: string, offset: number): boolean {
  if (offset <= 0 || offset > text.length) return false;
  return getMarkdownMathIndex(text).regions.some(
    (region) =>
      region.kind === "inline" && (region.to === offset || region.to === offset - 1),
  );
}

/** Whether `wrapOutsideMath` should add `$…$` around a snippet at `[from, to]`. */
export function shouldAutoWrapSnippet(text: string, from: number, to: number): boolean {
  const start = Math.max(0, Math.min(from, to));
  const end = Math.min(text.length, Math.max(from, to));
  if (start === end && findEmptyInlinePlaceholderAtForEdit(text, start)) return false;
  if (
    getMarkdownMathIndex(text).regions.some(
      (region) => start <= region.to && end >= region.from,
    )
  ) {
    return false;
  }

  if (hasUnclosedInlineMathBefore(text, from)) return false;
  if (from === to && touchesInlineMathClose(text, from)) return false;
  return true;
}

/** Move an empty cursor from just after `$…$` to before the closing `$`. */
export function resolveSnippetInsertPosition(
  text: string,
  from: number,
  to: number,
): { from: number; to: number } {
  if (from !== to) return { from, to };
  const region = getMarkdownMathIndex(text).regions.find(
    (entry) =>
      entry.kind === "inline" && (entry.to === from || entry.to === from - 1),
  );
  if (region) return { from: region.to - 1, to: region.to - 1 };
  return { from, to };
}

export function getMathContentBounds(region: MathRegion): { from: number; to: number } {
  if (region.kind === "display") {
    return { from: region.from + 2, to: region.to - 2 };
  }
  return { from: region.from + 1, to: region.to - 1 };
}

export function extractMathContent(text: string, region: MathRegion): string {
  const { from, to } = getMathContentBounds(region);
  return text.slice(from, to);
}

export function isValidMathRegion(text: string, region: MathRegion): boolean {
  if (region.from < 0 || region.to > text.length || region.from >= region.to) return false;
  return getMarkdownMathIndex(text).regions.some(
    (candidate) =>
      candidate.from === region.from &&
      candidate.to === region.to &&
      candidate.kind === region.kind,
  );
}

/** True when normal Markdown text contains an opening `$$` without a close. */
export function hasUnclosedDisplayMath(text: string): boolean {
  return getMarkdownMathIndex(text).hasUnclosedDisplay;
}
