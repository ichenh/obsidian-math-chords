export interface TextRange {
  from: number;
  to: number;
}

/** Markdown regions where textual math transformations must not run. */
export function findNonMathProtectedRanges(markdown: string): TextRange[] {
  const frontmatter = findFrontmatter(markdown);
  const blocks = findFencedCodeBlocks(markdown, frontmatter?.to ?? 0);
  if (frontmatter) blocks.unshift(frontmatter);
  return mergeRanges(blocks.concat(findInlineCodeAndHtml(markdown, blocks)));
}

interface OpenFence {
  from: number;
  depth: number;
  indent: number;
  marker: string;
  info: string;
  fenceIndent: number;
  contentFrom: number;
}

interface ClosedFence extends OpenFence, TextRange {
  contentTo: number;
}

/** Closed fences of the requested language, outside YAML and HTML containers. */
export function findRenderableCodeFences(
  markdown: string,
  language: string,
): Array<TextRange & { source: string }> {
  const frontmatter = findFrontmatter(markdown);
  const closed: ClosedFence[] = [];
  const blocks = findFencedCodeBlocks(markdown, frontmatter?.to ?? 0, closed);
  if (!closed.length) return [];
  if (frontmatter) blocks.unshift(frontmatter);
  const hidden = markdown.includes("<") ? findInlineCodeAndHtml(markdown, blocks) : [];
  const target = language.toLowerCase();
  const matches: Array<TextRange & { source: string }> = [];
  let index = 0;
  for (const fence of closed) {
    if (fence.info.trim().split(/[ \t]/, 1)[0].toLowerCase() !== target) continue;
    while (index < hidden.length && hidden[index].to <= fence.from) index += 1;
    if (index < hidden.length && hidden[index].from <= fence.from) continue;
    matches.push({ from: fence.from, to: fence.to, source: fenceSource(markdown, fence) });
  }
  return matches;
}

function fenceSource(markdown: string, fence: ClosedFence): string {
  const content = markdown.slice(fence.contentFrom, fence.contentTo).replace(/\r?\n$/, "");
  const indent = fence.indent + fence.fenceIndent;
  if (!fence.depth && !indent) return content;
  const quote = / {0,3}>[ \t]?/y;
  // Strip only the Markdown container prefix. Preserve any additional
  // indentation and literal '>' characters belonging to the source.
  return content.replace(/^[^\r\n]*/gm, (line) => {
    let start = 0;
    quote.lastIndex = 0;
    for (let depth = 0; depth < fence.depth && quote.test(line); depth++) {
      start = quote.lastIndex;
    }
    const limit = start + indent;
    while (start < limit && line[start] === " ") start++;
    return line.slice(start);
  });
}

export function editableRanges(
  length: number,
  protectedRanges: TextRange[],
  from = 0,
  to = length,
): TextRange[] {
  const start = clamp(from, 0, length);
  const end = clamp(to, start, length);
  const editable: TextRange[] = [];
  let cursor = start;

  for (const range of protectedRanges) {
    if (range.to <= start) continue;
    if (range.from >= end) break;
    if (cursor < range.from) editable.push({ from: cursor, to: Math.min(range.from, end) });
    cursor = Math.max(cursor, range.to);
    if (cursor >= end) break;
  }

  if (cursor < end) editable.push({ from: cursor, to: end });
  return editable;
}

export function mergeRanges(ranges: TextRange[]): TextRange[] {
  const sorted = [...ranges].sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: TextRange[] = [];
  for (const range of sorted) {
    const previous = merged[merged.length - 1];
    if (previous && range.from <= previous.to) previous.to = Math.max(previous.to, range.to);
    else merged.push({ ...range });
  }
  return merged;
}

function findFrontmatter(markdown: string): TextRange | null {
  const opening = /^(?:\uFEFF)?---[\t ]*(?:\r?\n|$)/.exec(markdown);
  if (!opening) return null;
  const closing = /^(?:---|\.\.\.)[\t ]*(?:\r?\n|$)/gm;
  closing.lastIndex = opening[0].length;
  const match = closing.exec(markdown);
  return { from: 0, to: match ? match.index + match[0].length : markdown.length };
}

/** Whole fenced blocks, including the closing newline or the end of an open block. */
function findFencedCodeBlocks(
  markdown: string,
  from: number,
  closed?: ClosedFence[],
): TextRange[] {
  const ranges: TextRange[] = [];
  let open: OpenFence | null = null;
  const quote = / {0,3}>[ \t]?/y;
  const listItem = / {0,3}(?:[-*+]|[0-9]{1,9}[.)])[ \t]{1,4}/y;
  let cursor = from;
  while (cursor < markdown.length) {
    const lineStart = cursor;
    const newline = markdown.indexOf("\n", cursor);
    cursor = newline < 0 ? markdown.length : newline + 1;

    let depth = 0;
    let contentStart = lineStart;
    quote.lastIndex = lineStart;
    while (quote.test(markdown)) {
      depth += 1;
      contentStart = quote.lastIndex;
    }

    const line = markdown.slice(contentStart, cursor);
    // Leaving a blockquote or a list item closes its unfinished fence.
    if (open && (depth < open.depth || (
      depth === open.depth && open.indent > 0 &&
      line.trim() && !line.startsWith(" ".repeat(open.indent))
    ))) {
      ranges.push({ from: open.from, to: lineStart });
      open = null;
    }
    if (open && depth !== open.depth) continue;

    let indent: number = open?.indent ?? 0;
    if (!open) {
      listItem.lastIndex = 0;
      while (listItem.test(line)) indent = listItem.lastIndex;
    }
    const match = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)/.exec(line.slice(indent));
    if (!match) continue;
    const [, padding, marker, info] = match;
    if (!open) {
      if (marker[0] === "`" && info.includes("`")) continue;
      open = {
        from: lineStart, depth, indent, marker, info,
        fenceIndent: padding.length, contentFrom: cursor,
      };
    } else if (marker.startsWith(open.marker) && /^[\t ]*$/.test(info)) {
      ranges.push({ from: open.from, to: cursor });
      closed?.push({ ...open, contentTo: lineStart, to: cursor });
      open = null;
    }
  }
  if (open) ranges.push({ from: open.from, to: markdown.length });
  return ranges;
}

/**
 * Index equal-length backtick runs so unmatched openers never rescan a chunk.
 * A run in a comment cannot start a code span, but may close one that opened
 * before the apparent comment. Resolve that precedence in source order below.
 */
function indexCodeSpanEnds(markdown: string, blocks: TextRange[]): Map<number, number> {
  const ends = new Map<number, number>();
  for (const chunk of editableRanges(markdown.length, blocks)) {
    const content = markdown.slice(chunk.from, chunk.to);
    const runs = /`+/g;
    const previous = new Map<number, number>();
    let match: RegExpExecArray | null;
    while ((match = runs.exec(content)) !== null) {
      const length = match[0].length;
      const at = chunk.from + match.index;
      const opener = previous.get(length);
      if (opener !== undefined) ends.set(opener, at + length);
      previous.set(length, at);
    }
  }
  return ends;
}

function findInlineCodeAndHtml(markdown: string, blocks: TextRange[]): TextRange[] {
  const ranges: TextRange[] = [];
  const spanEnds = indexCodeSpanEnds(markdown, blocks);
  const stack: Array<"pre" | "code"> = [];
  let blockStart = -1;
  let blockIndex = 0;
  const tokens = /<|`+/g;
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(markdown)) !== null) {
    const openAt = match.index;
    if (stack.length === 0) {
      while (blockIndex < blocks.length && blocks[blockIndex].to <= openAt) blockIndex += 1;
      const blocked = blocks[blockIndex];
      if (blocked && openAt >= blocked.from) {
        tokens.lastIndex = blocked.to;
        continue;
      }

      const end = spanEnds.get(openAt);
      if (end !== undefined && !isEscaped(markdown, openAt)) {
        ranges.push({ from: openAt, to: end });
        tokens.lastIndex = end;
        continue;
      }
    }

    if (markdown[openAt] !== "<") continue;
    if (markdown.startsWith("<!--", openAt)) {
      const commentEnd = markdown.indexOf("-->", openAt + 4);
      const to = commentEnd >= 0 ? commentEnd + 3 : markdown.length;
      if (stack.length === 0) ranges.push({ from: openAt, to });
      tokens.lastIndex = to;
      continue;
    }

    const tag = parseCodeTag(markdown, openAt);
    if (!tag) continue;
    tokens.lastIndex = tag.to;

    if (!tag.closing && !tag.selfClosing) {
      if (stack.length === 0) blockStart = openAt;
      stack.push(tag.name);
    } else if (tag.closing && stack[stack.length - 1] === tag.name) {
      stack.pop();
      if (stack.length === 0) {
        ranges.push({ from: blockStart, to: tag.to });
        blockStart = -1;
      }
    }
  }

  if (stack.length > 0 && blockStart >= 0) {
    ranges.push({ from: blockStart, to: markdown.length });
  }
  return ranges;
}

function parseCodeTag(
  text: string,
  from: number,
): { name: "pre" | "code"; closing: boolean; selfClosing: boolean; to: number } | null {
  // Reject ordinary less-than signs before scanning quoted tag attributes.
  const prefix = /<\s*(?:(\/)\s*)?(pre|code)(?=[\s/>])/iy;
  prefix.lastIndex = from;
  const match = prefix.exec(text);
  if (!match) return null;

  let quote: "\"" | "'" | null = null;
  let end = prefix.lastIndex;
  for (; end < text.length; end += 1) {
    const character = text[end];
    if (quote) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === "\"" || character === "'") {
      quote = character;
      continue;
    }
    if (character === "<") return null;
    if (character === ">") break;
  }
  if (end >= text.length) return null;

  const body = text.slice(from + 1, end);
  return {
    name: match[2].toLowerCase() as "pre" | "code",
    closing: Boolean(match[1]),
    selfClosing: /\/\s*$/.test(body),
    to: end + 1,
  };
}

/** A Markdown or TeX delimiter is escaped by an odd run of preceding backslashes. */
export function isEscaped(text: string, index: number): boolean {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
