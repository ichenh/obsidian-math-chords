import { EditorView } from "@codemirror/view";
import {
  eventMatchesLeader,
  formatSequence,
  normalizeSequenceKeys,
} from "./keys";
import { t } from "./l10n/locale";
import { hasChildren, withShortcut, type TrieNode } from "./trie";
import type { Shortcut } from "./types";
import { HintPopup } from "./hint";

export interface LeaderContext {
  isEnabled: () => boolean;
  getLeaderKey: () => string;
  getTrie: () => TrieNode;
  shouldShowHints: () => boolean;
  onCommit: (view: EditorView, shortcut: Shortcut) => void;
  onNotice: (message: string) => void;
  isMathEnvWrapEnabled?: () => boolean;
  getMathEnvWrapKeys?: () => string;
  onMathEnvWrap?: (view: EditorView) => void;
}

interface LeaderState {
  node: TrieNode | null;
  sequence: string[];
  pending: Shortcut | null;
}

export class LeaderController {
  private state: LeaderState = { node: null, sequence: [], pending: null };
  private readonly hint: HintPopup;
  private environment: Shortcut | null = null;

  constructor(
    private readonly ctx: LeaderContext,
    hint?: HintPopup,
  ) {
    this.hint = hint ?? new HintPopup();
  }

  destroy(): void {
    this.hint.destroy();
  }

  reset(): void {
    this.state = { node: null, sequence: [], pending: null };
    this.environment = null;
    this.hint.hide();
  }

  isArmed(): boolean {
    return this.state.node !== null;
  }

  /** Returns true when the event was consumed. Caller should preventDefault. */
  handleKeyDown(event: KeyboardEvent, view: EditorView): boolean {
    if (!this.ctx.isEnabled() || event.defaultPrevented || event.isComposing) {
      if (this.isArmed()) this.reset();
      return false;
    }
    if (event.repeat) {
      return this.isArmed() || eventMatchesLeader(event, this.ctx.getLeaderKey());
    }

    if (this.state.node) {
      return this.handleArmed(event, view, this.state.node);
    }

    if (eventMatchesLeader(event, this.ctx.getLeaderKey())) {
      let node = this.ctx.getTrie();
      const keys = this.ctx.getMathEnvWrapKeys?.();
      if (keys && this.ctx.isMathEnvWrapEnabled?.() && this.ctx.onMathEnvWrap) {
        // Treat the picker as a binding so it can share prefixes and appear in hints.
        this.environment = { keys, command: "", name: t("cmdWrapDisplayMathEnv") };
        node = withShortcut(node, this.environment);
      }
      this.state = { node, sequence: [], pending: null };
      this.refreshHints(view, node);
      return true;
    }

    return false;
  }

  private handleArmed(event: KeyboardEvent, view: EditorView, parent: TrieNode): boolean {
    const key = event.key.toLowerCase();

    if (key === "escape") {
      this.reset();
      return true;
    }

    const candidates = normalizeSequenceKeys(event);
    if (!candidates.length) return false;
    const token = candidates.find((key) => parent.children.has(key)) ?? candidates[0];
    const node = parent.children.get(token);
    if (!node && (token === "enter" || token === "space") && this.state.pending) {
      this.commit(view, this.state.pending);
      return true;
    }

    const next = [...this.state.sequence, token];
    if (!node) {
      this.reset();
      this.ctx.onNotice(t("noticeUndefinedChord", formatSequence(next, this.ctx.getLeaderKey())));
      return true;
    }

    this.state.node = node;
    this.state.sequence = next;
    if (node.shortcut && hasChildren(node)) {
      this.state.pending = node.shortcut;
      this.refreshHints(view, node);
      return true;
    }

    if (node.shortcut) {
      this.commit(view, node.shortcut);
      return true;
    }

    this.state.pending = null;
    this.refreshHints(view, node);
    return true;
  }

  private commit(view: EditorView, shortcut: Shortcut): void {
    const isEnvironment = shortcut === this.environment;
    this.reset();
    if (isEnvironment) this.ctx.onMathEnvWrap?.(view);
    else this.ctx.onCommit(view, shortcut);
  }

  private refreshHints(view: EditorView, node: TrieNode): void {
    if (!this.ctx.shouldShowHints()) {
      this.hint.hide();
      return;
    }

    this.hint.show(
      view,
      node,
      this.state.sequence,
      this.ctx.getLeaderKey(),
      this.state.pending,
    );
  }
}
