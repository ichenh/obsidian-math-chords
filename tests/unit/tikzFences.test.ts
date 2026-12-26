import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  findTikzFenceBlockAt,
  findTikzFenceBlocks,
} from "../../src/tikz/fences";

describe("TikZ fenced-code discovery", () => {
  it("finds backtick and tilde fences for the configured language", () => {
    const state = EditorState.create({
      doc: [
        "before",
        "```tikz",
        "\\draw (0,0) circle (1);",
        "```",
        "~~~tikz",
        "\\node {x};",
        "~~~~",
      ].join("\n"),
    });
    expect(findTikzFenceBlocks(state.doc, "tikz").map((block) => block.source)).toEqual([
      "\\draw (0,0) circle (1);",
      "\\node {x};",
    ]);
  });

  it("does not claim other code-block languages", () => {
    const state = EditorState.create({
      doc: "```tikz\n\\draw (0,0);\n```",
    });
    expect(findTikzFenceBlocks(state.doc, "tikz-math-chords")).toEqual([]);
  });

  it.each([
    ["> ", "> "],
    ["> > ", "> > "],
    ["- ", "  "],
    ["10. ", "    "],
    ["> 1) ", ">    "],
    ["  ", "  "],
  ])("extracts the source from %j while keeping the original offsets", (start, prefix) => {
    const before = "lead\n";
    const body = [
      start + "~~~TikZ title",
      prefix + "\\begin{tikzpicture}",
      prefix + "  \\draw (0,0) -- (1,1);",
      prefix.trimEnd(),
      prefix + "\\end{tikzpicture}",
      prefix + "~~~~",
    ].join("\n");
    const doc = before + body + "\nafter";
    const state = EditorState.create({ doc });
    const end = before.length + body.length;
    expect(findTikzFenceBlocks(state.doc, "tikz")).toEqual([{
      from: before.length, to: end, widgetAt: end,
      source: "\\begin{tikzpicture}\n  \\draw (0,0) -- (1,1);\n\n\\end{tikzpicture}",
    }]);
    expect(state.doc.toString()).toBe(doc);
  });

  it("skips nested examples and fences left open at a container boundary", () => {
    const state = EditorState.create({
      doc: [
        "> ````markdown", "> ```tikz", "> example", "> ```", "> ````",
        "- ~~~tikz", "  unfinished", "outside",
        "> ~~~tikz", "> also unfinished", "outside",
        "> ```tikz", "> > literal", "> ```",
      ].join("\n"),
    });
    expect(findTikzFenceBlocks(state.doc, "tikz").map((block) => block.source)).toEqual(["> literal"]);
  });

  it("skips frontmatter, nested examples, and unfinished fences", () => {
    const state = EditorState.create({
      doc: [
        "---", "example: |", "  ```tikz", "  yaml", "  ```", "---",
        "````markdown", "```tikz", "sample", "```", "````",
        "~~~text", "```tikz", "another", "```", "~~~",
        "```tikz", "real", "```",
        "```tikz", "in progress",
      ].join("\n"),
    });
    expect(findTikzFenceBlocks(state.doc, "tikz").map((block) => block.source)).toEqual(["real"]);
  });

  it.each([
    ["<!--", "-->"],
    ['<pre class="sample">', "</pre>"],
    ["<CODE>", "</CODE>"],
  ])("does not render a sample protected by %s", (open, close) => {
    const state = EditorState.create({
      doc: [
        open, "```tikz", "example", "```", close,
        "```tikz", "real", "```",
      ].join("\n"),
    });
    expect(findTikzFenceBlocks(state.doc, "tikz").map((block) => block.source)).toEqual(["real"]);
  });

  it("provides an outside position immediately after a closing fence", () => {
    const state = EditorState.create({
      doc: "```tikz\n\\draw (0,0);\n```",
    });
    const [block] = findTikzFenceBlocks(state.doc, "tikz");

    expect(findTikzFenceBlockAt([block], block.to - 1)).toBe(block);
    expect(findTikzFenceBlockAt([block], block.to)).toBeUndefined();
  });
});
