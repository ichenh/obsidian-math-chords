import { describe, expect, it, vi } from "vitest";
import type { App, Component } from "obsidian";
import { FORMULA_PANEL_INSERT_MIME } from "../../src/formulaPanelDrag";
import { createFormulaTemplate, createFormulaTemplateFolder } from "../../src/formulaTemplateModel";
import { renderFormulaTemplateTree } from "../../src/formulaTemplatePanel";
import type { FormulaTemplateNode } from "../../src/types";

const renderMarkdown = vi.hoisted(() => vi.fn());
vi.mock("obsidian", () => ({
  Modal: class {},
  MarkdownRenderer: { render: renderMarkdown },
  setIcon: vi.fn(),
}));
vi.mock("../../src/l10n/locale", () => ({ t: (key: string) => key }));

class TreeElement extends EventTarget {
  children: TreeElement[] = [];
  hidden = false;
  setText = vi.fn();
  setAttrs = vi.fn();
  addClass = vi.fn();
  constructor(readonly label = "") { super(); }
  private append(options?: { attr?: { title?: string }; cls?: string }) {
    const child = new TreeElement(options?.attr?.title ?? options?.cls);
    this.children.push(child);
    return child;
  }
  createEl(_tag: string, options: { attr?: { title?: string } }) { return this.append(options); }
  createSpan() { return this.append(); }
  createDiv(options: { cls?: string }) { return this.append(options); }
  toggleClass(name: string, value: boolean) {
    if (name === "is-hidden") this.hidden = value;
  }
  find(label: string): TreeElement | undefined {
    if (label === this.label) return this;
    for (const child of this.children) {
      const match = child.find(label);
      if (match) return match;
    }
  }
}

function setup(roots: FormulaTemplateNode[]) {
  const root = new TreeElement();
  const library = { roots };
  const onInsert = vi.fn();
  const tree = renderFormulaTemplateTree(root as unknown as HTMLElement, {
    app: {} as App, sourcePath: "", renderComponent: {} as Component,
    getRoots: () => library.roots,
    onChange: (next) => { library.roots = next; },
    onInsert,
  });
  return { root, tree, library, onInsert };
}

const template = { ...createFormulaTemplate(() => "first"), name: "Title", content: "**Hello**" };

describe("template panel", () => {
  it("keeps a matching empty folder and its parents visible without counting it as a template", () => {
    const folder = createFormulaTemplateFolder("Parent");
    folder.children.push(createFormulaTemplateFolder("Empty"));
    const { root, tree } = setup([folder, template]);
    expect(tree.applyFilter("missing").hasMatches).toBe(false);
    expect(tree.applyFilter("empty")).toEqual({ visibleTemplates: 0, hasMatches: true });
    expect(root.children.map((child) => child.hidden)).toEqual([false, true]);
    expect(tree.applyFilter("hello")).toEqual({ visibleTemplates: 1, hasMatches: true });
    expect(root.children.map((child) => child.hidden)).toEqual([true, false]);
  });

  it("preserves concurrent library edits while updating a template", () => {
    const { root, library } = setup([template]);
    const added = createFormulaTemplateFolder("New");
    library.roots = [{ ...template, content: "Revised" }, added];
    root.find("favoriteTemplate")?.dispatchEvent(new Event("click"));
    expect(library.roots).toEqual([{ ...template, content: "Revised", favorite: true }, added]);
  });

  it("keeps the reorder handle separate from drag insertion and supports keyboard insertion by title", () => {
    const { root, onInsert } = setup([template]);
    const dataTransfer = { setData: vi.fn(), effectAllowed: "" };
    root.find("dragToReorder")?.dispatchEvent(Object.assign(new Event("dragstart"), { dataTransfer }));
    expect(dataTransfer.setData).toHaveBeenCalledExactlyOnceWith("application/x-math-chords-template-node", "first");
    expect(dataTransfer.effectAllowed).toBe("move");
    const title = root.find(template.name);
    title?.dispatchEvent(Object.assign(new Event("dragstart"), { dataTransfer }));
    expect(dataTransfer.setData).toHaveBeenCalledWith(FORMULA_PANEL_INSERT_MIME, expect.any(String));
    title?.dispatchEvent(Object.assign(new Event("keydown"), { key: "Enter" }));
    expect(onInsert).toHaveBeenCalledExactlyOnceWith(template);
  });

  it("retains the Markdown text if preview rendering fails", async () => {
    renderMarkdown.mockRejectedValueOnce(new Error("Rendering failed"));
    const { root } = setup([template]);
    await Promise.resolve();
    expect(root.find("obsidian-math-chords-template-node-body")?.setText).toHaveBeenCalledWith(template.content);
  });
});
