import { describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import {
  decodeFormulaPanelDragPayload,
  FORMULA_PANEL_INSERT_MIME,
  readFormulaPanelDrop,
  encodeFormulaPanelDragPayload,
} from "../../src/formulaPanelDrag";
import {
  formulaPanelDropCursorField,
  setFormulaPanelDropPosition,
} from "../../src/formulaPanelDropCursor";

describe("formula panel drag payload", () => {
  it("round-trips shortcuts, environments, and Markdown templates", () => {
    const payloads = [
      { kind: "shortcut" as const, shortcut: { keys: "F", command: "\\frac{$$}{}" } },
      {
        kind: "environment" as const,
        environment: { name: "aligned", begin: "\\begin{aligned}", end: "\\end{aligned}" },
      },
      {
        kind: "template" as const,
        id: "maxwell",
        content: "## Maxwell\n\n$$E=mc^2$$",
      },
    ];

    for (const payload of payloads) {
      expect(decodeFormulaPanelDragPayload(encodeFormulaPanelDragPayload(payload)))
        .toEqual(payload);
    }
  });

  it("rejects malformed or unrelated drag data", () => {
    expect(decodeFormulaPanelDragPayload("")).toBeNull();
    expect(decodeFormulaPanelDragPayload("not json")).toBeNull();
    expect(decodeFormulaPanelDragPayload('{"kind":"template","content":42}'))
      .toBeNull();
    expect(decodeFormulaPanelDragPayload(
      '{"kind":"shortcut","shortcut":{"keys":"F"}}',
    )).toBeNull();
    expect(decodeFormulaPanelDragPayload(
      '{"kind":"shortcut","shortcut":{"keys":"Ctrl+Alt","command":"x"}}',
    )).toBeNull();
    expect(decodeFormulaPanelDragPayload(
      '{"kind":"environment","environment":{"name":"A","begin":" ","end":"x"}}',
    )).toBeNull();
  });

  it("does not read unrelated or previously handled document drops", () => {
    const getData = vi.fn(() => '{"kind":"template","content":"x"}');
    const drop = (type: string, defaultPrevented: boolean) => readFormulaPanelDrop({
      defaultPrevented, dataTransfer: { types: [type], getData },
    } as unknown as DragEvent);
    expect(drop("text/plain", false)).toBeNull();
    expect(drop(FORMULA_PANEL_INSERT_MIME, true)).toBeNull();
    expect(getData).not.toHaveBeenCalled();
    expect(drop(FORMULA_PANEL_INSERT_MIME, false)).toEqual({ kind: "template", content: "x" });
    expect(getData).toHaveBeenCalledExactlyOnceWith(FORMULA_PANEL_INSERT_MIME);
  });

  it("shows, moves, and clears the editor drop cursor decoration", () => {
    let state = EditorState.create({
      doc: "abc",
      extensions: [formulaPanelDropCursorField],
    });
    expect(state.field(formulaPanelDropCursorField).size).toBe(0);

    state = state.update({ effects: setFormulaPanelDropPosition.of(2) }).state;
    expect(state.field(formulaPanelDropCursorField).size).toBe(1);

    state = state.update({ effects: setFormulaPanelDropPosition.of(null) }).state;
    expect(state.field(formulaPanelDropCursorField).size).toBe(0);
  });
});
