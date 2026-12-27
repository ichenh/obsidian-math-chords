import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { appendShortcutsYaml, editShortcutYaml, formatShortcutCommand } from "../../src/shortcutYamlEdits";
import type { Shortcut } from "../../src/types";

const row: Shortcut = { keys: "F", command: "\\frac{x'}{2}" };
const second: Shortcut = { keys: "S", command: "\\sqrt{x}" };
const multiline = "\\begin{aligned}\nx&=a\\\\[2pt]\ny&=b\n\\end{aligned}";

describe("shortcut source edits", () => {
  it("never changes an untouched command, regardless of which interpretation was selected", () => {
    const source = "\uFEFF# header\r\n---\r\n- keys: F    # binding\r\n" +
      "  command: 'x+\\\\frac{1}{2}' # manual\r\n  extra: { enabled: true }\r\n" +
      "  name: \"Old\"   # label\r\n\r\n# footer\r\n...\r\n";
    for (const command of ["x+\\frac{1}{2}", "x+\\\\frac{1}{2}"]) {
      const before = { keys: "F", name: "Old", command };
      const text = editShortcutYaml(source, 0, before, { ...before, name: "新名称" });
      expect(text).toBe(source.replace('"Old"', '"新名称"'));
      expect(editShortcutYaml(source, 0, before, { ...before, group: "" })).toBe(source);
    }
  });

  it("emits literal TeX in changed and newly added single-line commands", () => {
    expect(formatShortcutCommand(row.command)).toBe("'\\frac{x''}{2}'");
    const source = "- keys: S\n  command: \"\\\\sqrt{x}\"  # keep\n";
    expect(editShortcutYaml(source, 0, second, row))
      .toBe("- keys: F\n  command: '\\frac{x''}{2}'  # keep\n");
    expect(appendShortcutsYaml(source, [row]))
      .toBe(source + "- keys: 'F'\n  command: '\\frac{x''}{2}'\n");
  });

  it("retains a BOM immediately before a column-zero shortcut", () => {
    const source = "\uFEFF- keys: S\r\n  command: '\\sqrt{x}'\r\n";
    expect(editShortcutYaml(source, 0, second, row))
      .toBe("\uFEFF- keys: F\r\n  command: '\\frac{x''}{2}'\r\n");
  });

  it("keeps new fields and added shortcuts ahead of trailing document comments", () => {
    const source = "# top\n  - keys: S\n    command: '\\sqrt{x}'\n\n# end\n...\n";
    const edited = editShortcutYaml(source, 0, second, { ...second, group: "B's", name: "测试" });
    expect(edited).toBe(source.replace("\n\n#", "\n    name: '测试'\n    group: 'B''s'\n\n#"));
    expect(appendShortcutsYaml(edited, [row])).toBe(
      edited.replace("\n\n#", "\n  - keys: 'F'\n    command: '\\frac{x''}{2}'\n\n#"),
    );
  });

  it("preserves comments and CRLF when replacing a block or converting a scalar to literal TeX", () => {
    for (const old of ["'x'   # notes", ">-   # notes\r\n    x"]) {
      const source = "- keys: F\r\n  command: " + old + "\r\n  name: Sample\r\n";
      const text = editShortcutYaml(source, 0, { keys: "F", command: "x" }, { ...row, command: multiline });
      expect(text).toBe(source.replace(old, "|-   # notes\r\n    " + multiline.replace(/\n/g, "\r\n    ")));
      expect(parse(text)).toEqual([{ ...row, command: multiline, name: "Sample" }]);
    }
  });

  it.each(["", "[]", "---\n# header\n...\n", "# header\r\n", "[ ] # note", "\uFEFF"])(
    "handles empty files and sequences %j", (source) => {
      const text = appendShortcutsYaml(source, [row, second]);
      expect(parse(text)).toEqual([row, second]);
      if (source.includes("#")) expect(text).toContain(source.match(/#[^\r\n]*/)?.[0]);
    },
  );

  it("fills a blank label without moving its inline comment", () => {
    const source = "- keys: S\n  command: \\sqrt{x}\n  name:   # placeholder\n";
    expect(editShortcutYaml(source, 0, second, { ...second, name: "Root" }))
      .toBe(source.replace("name:", "name: 'Root'"));
  });

  it("fills a trailing blank field and adds a new label in the same edit", () => {
    const source = "- keys: S\n  command: abc\n  group:\n";
    const before = { ...second, command: "abc" };
    const after = { ...second, command: "2026-10-23", group: "Custom", name: "Date" };
    const text = editShortcutYaml(source, 0, before, after);
    expect(text).toContain("command: '2026-10-23'");
    expect(parse(text)).toEqual([after]);
  });

  it("keeps exact trailing command breaks when adding a field at EOF", () => {
    const source = "- keys: F\n  command: abc # note";
    const after = { ...row, command: "a\nb\n\n", name: "Sample" };
    const text = editShortcutYaml(source, 0, { ...row, command: "abc" }, after);
    expect(parse(text)).toEqual([after]);
    expect(text).toContain("# note");
  });

  it.each([multiline, multiline + "\n", multiline + "\n\n", multiline.replace(/\n/g, "\r\n")])(
    "preserves exact command line breaks in new records %#", (command) => {
      const entry = { ...row, command };
      expect(parse(appendShortcutsYaml("", [entry]))).toEqual([entry]);
    },
  );

  it("keeps every actual comment when deleting the last shortcut, including block headers", () => {
    const source = "# header\n- keys: X # inline\n  command: |- # TeX\n    #1\n  # note\n# footer\n";
    const text = editShortcutYaml(source, 0, { keys: "X", command: "#1" }, null);
    expect(text).toBe("# header\n# inline\n  # TeX\n[]\n  # note\n# footer\n");
    expect(parse(text)).toEqual([]);
  });

  it("keeps sibling formatting and comments when deleting a block entry", () => {
    const first = "- keys: S\n  command: \\sqrt{x}\n";
    const middle = "- {keys: Y, command: y}  # saved\n";
    const last = "\n# group header\n-  keys:  Z\n   command:  'z'";
    expect(editShortcutYaml(first + middle + last, 1, { keys: "Y", command: "y" }, null))
      .toBe(first + "# saved\n" + last);
  });

  it("supports flow sequences with comments and trailing commas", () => {
    const source = "[{keys: S, command: '\\sqrt{x}'}, # note\n {keys: X, command: x}, ] # end";
    const edited = editShortcutYaml(source, 0, second, { ...second, name: "x, y" });
    const text = appendShortcutsYaml(edited, [row]);
    expect(parse(text)).toEqual([{ ...second, name: "x, y" }, { keys: "X", command: "x" }, row]);
    for (const index of [0, 1, 2]) {
      const without = editShortcutYaml(text, index, second, null);
      expect(without).toContain("# note");
      expect(without).toContain("# end");
      expect(parse(without)).toHaveLength(2);
    }
  });

  it("fails closed for malformed, non-sequence or aliased targets", () => {
    expect(() => appendShortcutsYaml("[{", [row])).toThrow();
    expect(() => appendShortcutsYaml("name: test", [row])).toThrow();
    expect(() => editShortcutYaml("- &a { keys: S, command: x }\n- *a", 1, row, null)).toThrow();
  });
});
