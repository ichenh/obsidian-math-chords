import { editorLivePreviewField, finishRenderMath, renderMath } from "obsidian";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import type { Text } from "@codemirror/state";
import {
  extractMathContent,
  findMathRegionAt,
  hasUnclosedDisplayMath,
  isValidMathRegion,
  MAX_DOC_LENGTH,
} from "./math";
import { logAndNotice } from "./errors";
import { t } from "./l10n/locale";

const PREVIEW_GAP = 8;

export interface InlinePreviewContext {
  isEnabled: () => boolean;
  isActiveView: (view: EditorView) => boolean;
}

function isLivePreview(view: EditorView): boolean {
  try {
    return view.state.field(editorLivePreviewField);
  } catch {
    return false;
  }
}

function mergeClientRects(rects: ArrayLike<DOMRect>): DOMRect | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;

  for (let index = 0; index < rects.length; index++) {
    const rect = rects[index];
    if (rect.width === 0 && rect.height === 0) continue;
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }

  if (left === Infinity) return null;
  return new DOMRect(left, top, right - left, bottom - top);
}

function clampDomOffset(node: Node, offset: number): number {
  if (node.nodeType === Node.TEXT_NODE) {
    return Math.max(0, Math.min(offset, node.textContent?.length ?? 0));
  }
  return Math.max(0, Math.min(offset, node.childNodes.length));
}

function getDomRangeRect(view: EditorView, from: number, to: number): DOMRect | null {
  const range = view.dom.ownerDocument.createRange();
  try {
    const start = view.domAtPos(from);
    const end = view.domAtPos(to);
    range.setStart(start.node, clampDomOffset(start.node, start.offset));
    range.setEnd(end.node, clampDomOffset(end.node, end.offset));
  } catch {
    return null;
  }

  return mergeClientRects(range.getClientRects()) ?? nullIfEmpty(range.getBoundingClientRect());
}

function nullIfEmpty(rect: DOMRect): DOMRect | null {
  if (rect.width === 0 && rect.height === 0) return null;
  return rect;
}

function getCoordsRect(view: EditorView, from: number, to: number): DOMRect | null {
  const open = view.coordsAtPos(from, -1);
  if (!open) return null;

  const close = view.coordsAtPos(to, 1);
  if (!close) {
    return new DOMRect(open.left, open.top, 24, Math.max(open.bottom - open.top, 18));
  }

  const top = Math.min(open.top, close.top);
  const bottom = Math.max(open.bottom, close.bottom);
  return new DOMRect(open.left, top, Math.max(close.right - open.left, 24), Math.max(bottom - top, 18));
}

function nodeAsElement(node: Node | null): HTMLElement | null {
  if (!node) return null;
  if (node.nodeType === Node.ELEMENT_NODE) {
    const element = node as HTMLElement;
    return element.instanceOf(HTMLElement) ? element : null;
  }
  const parent = node.parentElement;
  return parent?.instanceOf(HTMLElement) ? parent : null;
}

function findRenderedMathRect(view: EditorView): DOMRect | null {
  const selection = view.dom.ownerDocument.getSelection();
  if (!selection?.anchorNode || !view.dom.contains(selection.anchorNode)) return null;

  let element = nodeAsElement(selection.anchorNode);

  while (element && element !== view.dom) {
    if (
      element.classList.contains("mjx-container") ||
      element.classList.contains("MathJax") ||
      element.tagName === "MJX-CONTAINER"
    ) {
      return element.getBoundingClientRect();
    }

    if (element.classList.contains("cm-line")) {
      // Other rendered formulas can share this line. Anchor on the active
      // source delimiters only when they unambiguously form a single pair.
      const delimiters = element.querySelectorAll(".cm-formatting-math");
      if (delimiters.length === 2) {
        const merged = mergeClientRects([
          delimiters[0].getBoundingClientRect(),
          delimiters[delimiters.length - 1].getBoundingClientRect(),
        ]);
        if (merged) return merged;
      }
    }

    element = element.parentElement;
  }

  return null;
}

function getCaretRect(view: EditorView): DOMRect | null {
  const selection = view.dom.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) return null;

  const live = selection.getRangeAt(0);
  if (!view.dom.contains(live.startContainer)) return null;

  const collapsed = live.cloneRange();
  collapsed.collapse(true);
  return mergeClientRects(collapsed.getClientRects()) ?? nullIfEmpty(collapsed.getBoundingClientRect());
}

function getInlineMathAnchorRect(
  view: EditorView,
  region: { from: number; to: number },
): DOMRect | null {
  const livePreview = isLivePreview(view);

  const domRange = getDomRangeRect(view, region.from, region.to);

  if (livePreview) {
    const rendered = findRenderedMathRect(view);
    if (rendered) {
      if (!domRange || domRange.width < 4) return rendered;
      return new DOMRect(
        domRange.left,
        Math.min(domRange.top, rendered.top),
        Math.max(domRange.width, rendered.width),
        Math.max(domRange.height, rendered.height),
      );
    }
  }

  if (domRange) return domRange;
  const coords = getCoordsRect(view, region.from, region.to);
  if (coords) return coords;

  const caret = getCaretRect(view);
  if (caret) {
    const open = view.coordsAtPos(region.from, -1);
    const left = open?.left ?? caret.left;
    return new DOMRect(left, caret.top, Math.max(caret.width, 48), Math.max(caret.height, 18));
  }

  return null;
}

/**
 * Obsidian MathJax preview — same engine/fonts as rendered $$…$$ in the note.
 * Host lives on document.body (not Shadow DOM) so MathJax CSS applies.
 */
class InlinePreviewLayer {
  private readonly host: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly body: HTMLElement;
  private mathFlushTimer: number | null = null;
  private renderGeneration = 0;
  private renderedLatex: string | null = null;
  private lastAnchor: DOMRect | null = null;
  private readonly ownerWindow: Window;

  constructor(ownerDocument: Document) {
    this.ownerWindow = ownerDocument.defaultView ?? window;
    this.host = ownerDocument.body.createDiv({
      cls: "obsidian-math-chords-inline-preview-host is-hidden",
    });
    this.panel = this.host.createDiv({ cls: "obsidian-math-chords-inline-preview-panel" });
    this.body = this.panel.createDiv({ cls: "obsidian-math-chords-inline-preview-body" });
  }

  destroy(): void {
    this.hide();
    this.host.remove();
  }

  hide(): void {
    this.renderGeneration++;
    this.renderedLatex = null;
    if (this.mathFlushTimer !== null) {
      this.ownerWindow.clearTimeout(this.mathFlushTimer);
      this.mathFlushTimer = null;
    }
    this.host.addClass("is-hidden");
  }

  show(latex: string, anchor: DOMRect): void {
    this.lastAnchor = anchor;
    const trimmed = latex.trim();
    // Caret movement, scrolling, and layout changes only move unchanged math.
    if (trimmed && trimmed === this.renderedLatex) {
      this.positionHost();
      this.adaptSize();
      return;
    }
    const generation = ++this.renderGeneration;
    this.renderedLatex = null;
    if (this.mathFlushTimer !== null) {
      this.ownerWindow.clearTimeout(this.mathFlushTimer);
      this.mathFlushTimer = null;
    }
    this.body.empty();

    if (!trimmed) {
      this.body.createDiv({
        cls: "obsidian-math-chords-inline-preview-placeholder",
        text: t("previewPlaceholder"),
      });
      this.positionHost();
      this.adaptSize();
    } else {
      if (!this.tryAppendMath(trimmed)) return;
      this.renderedLatex = trimmed;
      this.positionHost();
      this.adaptSize();
      this.scheduleMathFlush(generation, trimmed);
    }
  }

  private positionHost(): void {
    const anchor = this.lastAnchor;
    if (!anchor) return;

    const win = this.ownerWindow;
    const left = Math.max(8, Math.min(anchor.left, win.innerWidth - 80));

    this.host.removeClass("is-hidden");
    const height = this.host.offsetHeight;
    const fitsAbove = anchor.top >= height + PREVIEW_GAP + 8;
    const top = Math.max(
      8,
      Math.min(anchor.bottom + PREVIEW_GAP, win.innerHeight - height - 8),
    );
    this.host.setCssProps({
      "--mc-preview-left": `${left}px`,
      "--mc-preview-top": fitsAbove ? "auto" : `${top}px`,
      "--mc-preview-bottom": fitsAbove
        ? `${win.innerHeight - anchor.top + PREVIEW_GAP}px`
        : "auto",
    });
  }

  /** Shrink the panel to rendered math; scroll horizontally only when needed. */
  private adaptSize(): void {
    const anchor = this.lastAnchor;
    if (!anchor) return;

    const win = this.ownerWindow;
    const maxWidth = Math.min(win.innerWidth * 0.92, 640);
    const contentWidth = Math.ceil(this.panel.scrollWidth);
    const needsScroll = contentWidth > maxWidth;

    this.panel.toggleClass("is-scroll-x", needsScroll);
    if (needsScroll) {
      this.panel.setCssProps({ "--mc-preview-max-width": `${maxWidth}px` });
    }

    const panelWidth = Math.min(contentWidth, maxWidth);
    const left = Math.max(8, Math.min(anchor.left, win.innerWidth - panelWidth - 8));
    this.host.setCssProps({ "--mc-preview-left": `${left}px` });
  }

  private appendMath(latex: string): void {
    const mathEl = renderMath(latex, false);
    mathEl.addClass("obsidian-math-chords-inline-preview-math");
    this.body.appendChild(mathEl);
  }

  private tryAppendMath(latex: string): boolean {
    try {
      this.appendMath(latex);
      return true;
    } catch (error) {
      this.hide();
      logAndNotice(t("noticeCouldNotRenderPreview"), error);
      return false;
    }
  }

  private scheduleMathFlush(generation: number, latex: string): void {
    if (this.mathFlushTimer) this.ownerWindow.clearTimeout(this.mathFlushTimer);
    this.mathFlushTimer = this.ownerWindow.setTimeout(() => {
      this.mathFlushTimer = null;
      void this.flushAndRetryIfEmpty(generation, latex);
    }, 0);
  }

  private async flushAndRetryIfEmpty(generation: number, latex: string): Promise<void> {
    try {
      await finishRenderMath();
    } catch (error) {
      if (generation !== this.renderGeneration) return;
      this.renderedLatex = null;
      logAndNotice(t("noticeCouldNotRenderPreview"), error);
      return;
    }
    if (generation !== this.renderGeneration || this.host.hasClass("is-hidden")) return;

    await new Promise<void>((resolve) => {
      this.ownerWindow.requestAnimationFrame(() =>
        this.ownerWindow.requestAnimationFrame(() => resolve()),
      );
    });
    if (generation !== this.renderGeneration || this.host.hasClass("is-hidden")) return;

    if (!this.isMathVisible()) {
      this.body.empty();
      if (!this.tryAppendMath(latex)) return;
      try {
        await finishRenderMath();
      } catch (error) {
        if (generation !== this.renderGeneration) return;
        this.renderedLatex = null;
        logAndNotice(t("noticeCouldNotRenderPreview"), error);
      }
    }

    if (generation !== this.renderGeneration || this.host.hasClass("is-hidden")) return;
    this.adaptSize();
  }

  private isMathVisible(): boolean {
    const mjx = this.body.querySelector("mjx-container, .mjx-container, .MathJax");
    if (!mjx?.instanceOf(HTMLElement)) return false;
    const rect = mjx.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  }
}

export function createInlineMathPreviewPlugin(ctx: InlinePreviewContext) {
  return ViewPlugin.fromClass(
    class {
      private layer: InlinePreviewLayer | null = null;
      private rafId = 0;
      private cachedDocument: Text | null = null;
      private cachedText = "";
      private readonly ownerWindow: Window;

      constructor(private readonly view: EditorView) {
        this.ownerWindow = view.dom.ownerDocument.defaultView ?? window;
        this.layer = new InlinePreviewLayer(view.dom.ownerDocument);
      }

      destroy(): void {
        if (this.rafId) {
          this.ownerWindow.cancelAnimationFrame(this.rafId);
          this.rafId = 0;
        }
        this.layer?.destroy();
        this.layer = null;
      }

      update(update: ViewUpdate): void {
        if (!this.layer) return;

        if (!ctx.isEnabled() || !ctx.isActiveView(this.view)) {
          this.layer.hide();
          return;
        }

        if (
          !update.docChanged &&
          !update.selectionSet &&
          !update.focusChanged &&
          !update.viewportChanged &&
          !update.geometryChanged
        ) {
          return;
        }

        if (this.rafId) this.ownerWindow.cancelAnimationFrame(this.rafId);
        this.rafId = this.ownerWindow.requestAnimationFrame(() => {
          this.rafId = 0;
          this.refresh();
        });
      }

      private refresh(): void {
        if (!this.layer || !ctx.isEnabled() || !ctx.isActiveView(this.view)) {
          this.layer?.hide();
          return;
        }

        const doc = this.view.state.doc;
        if (doc.length > MAX_DOC_LENGTH) {
          this.cachedDocument = null;
          this.cachedText = "";
          this.layer.hide();
          return;
        }
        if (doc !== this.cachedDocument) {
          this.cachedDocument = doc;
          this.cachedText = doc.toString();
        }
        const text = this.cachedText;
        if (hasUnclosedDisplayMath(text)) {
          this.layer.hide();
          return;
        }

        const offset = this.view.state.selection.main.head;
        const region = findMathRegionAt(text, offset);
        if (!region || region.kind !== "inline" || !isValidMathRegion(text, region)) {
          this.layer.hide();
          return;
        }

        const latex = extractMathContent(text, region);
        const anchor = getInlineMathAnchorRect(this.view, region);
        if (!anchor) {
          this.layer.hide();
          return;
        }

        this.layer.show(latex, anchor);
      }
    },
  );
}
