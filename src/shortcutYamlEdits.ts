import { CST, isMap, isScalar, isSeq, parseDocument, stringify, type YAMLMap, type YAMLSeq } from "yaml";
import type { Shortcut } from "./types";

type Field = keyof Shortcut;
type Edit = { start: number; end: number; text: string };
const fields: Field[] = ["keys", "command", "name", "group"];

function apply(source: string, edits: Edit[]): string {
  // Every offset belongs to the original source, including comments and the BOM.
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, start) + text + source.slice(end);
  }
  return source;
}

function readSequence(source: string) {
  // A leading BOM must not shift a column-zero sequence marker. Replacing it
  // in the parser input only keeps every original source offset intact.
  const doc = parseDocument(source.replace(/^\uFEFF/, "\n"), { keepSourceTokens: true });
  if (doc.errors.length) throw doc.errors[0];
  const seq = doc.contents;
  if (!seq || (isScalar(seq) && seq.source === "")) return { seq: null, end: doc.range[1] };
  if (!isSeq(seq) || !seq.srcToken) throw new Error("Expected a YAML sequence.");
  return { seq, end: doc.range[1] };
}

function newline(source: string): string {
  return source.includes("\r\n") ? "\r\n" : "\n";
}

/** YAML single quotes leave every LaTeX backslash literal. */
export function formatShortcutCommand(command: string): string {
  if (/[\p{Cc}\u2028\u2029]/u.test(command)) return JSON.stringify(command);
  return "'" + command.replace(/'/g, "''") + "'";
}

function formatValue(
  field: Field,
  value: string,
  indent: number | null,
  eol: string,
  original?: CST.FlowScalar | CST.BlockScalar,
): string {
  const block = original?.type === "block-scalar" ? original : null;
  const suffix = block ? block.props.slice(1).map((p) => CST.stringify(p)).join("") : "";
  if (indent !== null && (block || value.includes("\n")) && !value.includes("\r")) {
    const scalar = CST.createScalarToken(value, { type: "BLOCK_LITERAL", indent: indent + 2 });
    if (scalar.type === "block-scalar") {
      const header = CST.stringify(scalar.props[0]);
      const body = scalar.source.replace(/\n/g, eol);
      return header + (suffix || eol) + body;
    }
  }
  if (field !== "command" && original?.type === "double-quoted-scalar") return JSON.stringify(value);
  // The host also resolves dates and binary integers from unquoted YAML.
  if (original?.type === "scalar" && !/^[+-]?\d|[\r\n]/.test(value) &&
      (indent !== null || !/[[\]{},]/.test(value))) {
    const plain = stringify(value, { lineWidth: 0 }).trimEnd();
    if (plain === value) return plain;
  }
  return formatShortcutCommand(value) + suffix;
}

function appendLines(source: string, end: number, lines: string[], forceBreak = false): Edit {
  const eol = newline(source);
  // The range of an empty mapping value ends before its line break.
  if (source[end - 1] !== "\n" && source.startsWith(eol, end)) end += eol.length;
  const needsBreak = end > 0 && source[end - 1] !== "\n";
  const keepBreak = forceBreak || end < source.length || source.endsWith("\n");
  return {
    start: end, end,
    text: (needsBreak ? eol : "") + lines.join(eol) + (keepBreak ? eol : ""),
  };
}

function appendFlow(
  source: string,
  collection: YAMLSeq.Parsed | YAMLMap.Parsed,
  additions: string[],
): Edit[] {
  const token = collection.srcToken;
  if (token?.type !== "flow-collection") throw new Error("Expected a flow collection.");
  const close = token.end[0].offset;
  const last = collection.items[collection.items.length - 1];
  const end = !last ? close : ("key" in last ? last.value?.range[1] : last.range[1]);
  if (end == null) throw new Error("Cannot locate the last value.");
  const text = additions.join(", ");
  const tail = source.slice(end, close);
  if (tail.includes("#")) {
    // Keep an inline comment attached to the preceding element.
    const comma = token.items[collection.items.length]?.start.some((t) => t.type === "comma");
    const edits: Edit[] = [{ start: close, end: close, text }];
    if (!comma) edits.push({ start: end, end, text: "," });
    return edits;
  }
  return [{ start: end, end, text: (last ? ", " : "") + text }];
}

export function appendShortcutsYaml(source: string, entries: readonly Shortcut[]): string {
  if (!entries.length) return source;
  const { seq, end } = readSequence(source);
  const flow = seq?.flow;
  const eol = newline(source);
  const indent = seq?.srcToken?.indent ?? 0;
  const pad = " ".repeat(indent);
  let forceBreak = false;
  const rows = entries.map((entry) => {
    const pairs = fields.filter((field) => entry[field] !== undefined).map((field) => {
      const value = entry[field]!;
      const text = formatValue(field, value, flow ? null : indent + 2, eol);
      forceBreak = text.endsWith(eol) && value.endsWith("\n");
      return field + ": " + text.replace(/\r?\n$/, "");
    });
    return flow ? "{ " + pairs.join(", ") + " }" : pad + "- " + pairs.join(eol + pad + "  ");
  });
  if (seq?.flow) return apply(source, appendFlow(source, seq, rows));
  const last = seq?.items[seq.items.length - 1];
  const position = last && isMap(last) ? last.range[last.flow ? 2 : 1] : end;
  return apply(source, [appendLines(source, position, rows, forceBreak)]);
}

function retainedComments(source: string, item: CST.CollectionItem, start: number, end: number): string {
  // Only parser-confirmed comments qualify. A '#' in a command is user data.
  const offsets: number[] = [];
  CST.visit(item, ({ start: prefix, sep, key, value }) => {
    const tokens: CST.Token[] = [...prefix, ...(sep ?? [])];
    for (const node of [key, value]) {
      if (node && "end" in node && node.end) tokens.push(...node.end);
      if (node?.type === "block-scalar") tokens.push(...node.props);
    }
    for (const token of tokens) {
      if (token.type === "comment" && token.offset >= start && token.offset < end) offsets.push(token.offset);
    }
  });
  return offsets.sort((a, b) => a - b).map((at) => {
    const from = Math.max(start, source.lastIndexOf("\n", at) + 1);
    const next = source.indexOf("\n", at);
    const indent = source.slice(from, at).match(/^[ \t]*/)?.[0] ?? "";
    return indent + source.slice(at, next < 0 ? end : next + 1);
  }).join("");
}

function removeEntry(source: string, seq: YAMLSeq.Parsed, index: number, map: YAMLMap.Parsed): string {
  const token = seq.srcToken!;
  const item = token.items[index];
  if (token.type === "flow-collection") {
    const [start, end] = map.range;
    const edits = [{ start, end, text: retainedComments(source, item, start, end) }];
    const separator = (index ? item : token.items[1])?.start.find((t) => t.type === "comma");
    if (separator) edits.push({ start: separator.offset, end: separator.offset + 1, text: "" });
    return apply(source, edits);
  }
  const dash = item.start.find((t) => t.type === "seq-item-ind");
  if (!dash) throw new Error("Missing sequence indicator.");
  const start = dash.offset - token.indent;
  const end = map.range[map.flow ? 2 : 1];
  let text = retainedComments(source, item, start, end);
  if (seq.items.length === 1) {
    const eol = newline(source);
    if (text && !text.endsWith("\n")) text += eol;
    text += " ".repeat(token.indent) + "[]" + (source[end - 1] === "\n" ? eol : "");
  }
  return apply(source, [{ start, end, text }]);
}

export function editShortcutYaml(
  source: string,
  index: number,
  before: Shortcut,
  after: Shortcut | null,
): string {
  const { seq } = readSequence(source);
  const map = seq?.items[index];
  if (!seq || !isMap(map) || !map.srcToken) throw new Error("Cannot safely edit this shortcut.");
  if (!after) return removeEntry(source, seq, index, map);

  const edits: Edit[] = [];
  const extras: string[] = [];
  const eol = newline(source);
  const indent = map.flow ? null : map.srcToken.indent;
  for (const field of fields) {
    if ((before[field] ?? "") === (after[field] ?? "")) continue;
    const pair = map.items.find((p) => isScalar(p.key) && p.key.value === field);
    const value = after[field] ?? "";
    if (!pair) {
      extras.push(field + ": " + formatValue(field, value, indent, eol));
      continue;
    }
    if (!isScalar(pair.value)) throw new Error("Expected a scalar shortcut field.");
    const original = pair.value.srcToken;
    const [start, valueEnd, nodeEnd] = pair.value.range;
    if (!original) {
      const colon = pair.srcToken?.sep?.find((token) => token.type === "map-value-ind");
      if (!colon) throw new Error("Cannot safely fill an empty shortcut field.");
      const at = colon.offset + 1;
      edits.push({ start: at, end: at, text: " " + formatShortcutCommand(value) });
      continue;
    }
    let text = formatValue(field, value, indent, eol, original);
    let end = valueEnd;
    if (text.endsWith("\n")) {
      if (original?.type !== "block-scalar") {
        const line = text.indexOf(eol);
        const suffix = source.slice(valueEnd, nodeEnd).replace(/\r?\n$/, "");
        text = text.slice(0, line) + suffix + text.slice(line);
        end = nodeEnd;
      }
      // A keep-chomped scalar would absorb blank lines belonging to the next entry.
      if (value.endsWith("\n\n") && /^[ \t]*\r?\n/.test(source.slice(end))) {
        text = formatShortcutCommand(value) + text.slice(text.search(/[ \t\r\n]/), text.indexOf(eol) + eol.length);
      }
      if (end === source.length && !source.endsWith("\n") && !value.endsWith("\n")) text = text.slice(0, -eol.length);
    }
    edits.push({ start, end, text });
  }
  if (extras.length) {
    if (indent === null) edits.push(...appendFlow(source, map, extras));
    else {
      const insertion = appendLines(source, map.range[1], extras.map((s) => " ".repeat(indent) + s));
      if (insertion.text.startsWith(eol) && edits.some((e) => e.end === insertion.start && e.text.endsWith(eol))) {
        insertion.text = insertion.text.slice(eol.length);
      }
      edits.push(insertion);
    }
  }
  return apply(source, edits);
}
