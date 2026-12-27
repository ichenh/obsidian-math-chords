import type { App } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type ObsidianMathChordsPlugin from "../../src/main";
import {
  notifyShortcutFailure,
  openResetDialog,
  openShortcutCompatibilityDialog,
} from "../../src/shortcutDialogs";
import { ShortcutConflict } from "../../src/shortcutStore";

const view = vi.hoisted(() => ({
  opened: vi.fn(),
  closed: vi.fn(),
  notice: vi.fn(),
  disabled: vi.fn(),
  buttons: new Map<string, () => void | Promise<void>>(),
  commands: [] as string[],
  selected: "",
  select: vi.fn<(mode: string) => void>(),
}));

vi.mock("../../src/l10n/locale", () => ({
  t: (key: string, ...values: string[]) => [key, ...values].join(" "),
}));
vi.mock("obsidian", () => {
  class Element {
    createEl(tag: string, options?: { text: string }) {
      if (tag === "pre" && options?.text) view.commands.push(options.text);
      return new Element();
    }
  }
  class Control {
    label = "";
    buttonEl = { addClass: vi.fn() };
    setButtonText(label: string) { this.label = label; return this; }
    setCta() { return this; }
    setDisabled = view.disabled;
    onClick(action: () => void | Promise<void>) { view.buttons.set(this.label, action); }
    addOption() { return this; }
    setValue(value: string) { view.selected = value; return this; }
    onChange(update: (value: string) => void) { view.select.mockImplementation(update); }
  }
  return {
    Modal: class {
      contentEl = new Element();
      setTitle = vi.fn();
      open = view.opened;
      close = view.closed;
    },
    Notice: class { constructor(message: string) { view.notice(message); } },
    Setting: class {
      setName() { return this; }
      setDesc() { return this; }
      addButton(render: (button: Control) => void) { render(new Control()); return this; }
      addDropdown(render: (dropdown: Control) => void) { render(new Control()); return this; }
    },
  };
});

const app = {} as App;
const saved = vi.fn();
const setShortcutMode = vi.fn();
const resetToDefaults = vi.fn();
const sample = {
  keys: "F",
  literal: "x+\\\\frac{1}{2}",
  legacy: "x+\\frac{1}{2}",
  current: "x+\\\\frac{1}{2}",
};

function plugin(differences = [sample]) {
  return {
    shortcutMode: "0.5.17",
    shortcutDifferences: differences,
    setShortcutMode,
    resetToDefaults,
  } as unknown as ObsidianMathChordsPlugin;
}

beforeEach(() => {
  vi.clearAllMocks();
  view.buttons.clear();
  view.commands.length = 0;
  resetToDefaults.mockResolvedValue("backup/shortcuts.yaml");
});

describe("shortcut dialogs", () => {
  it("reports unsafe local edits separately from external file changes", () => {
    notifyShortcutFailure(new ShortcutConflict("unsafe"), "fallback");
    expect(view.notice).toHaveBeenCalledExactlyOnceWith("noticeShortcutUnsafeEdit");
  });

  it("shows only ambiguous entries as literal text and does not save on cancel", async () => {
    openShortcutCompatibilityDialog(app, plugin([]), saved);
    expect(view.opened).not.toHaveBeenCalled();
    openShortcutCompatibilityDialog(app, plugin(), saved);
    expect(view.commands).toEqual([sample.literal, sample.legacy, sample.current]);
    expect(view.selected).toBe("0.5.17");
    view.select("0.5.16");
    await view.buttons.get("cancelButton")!();
    expect(setShortcutMode).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
  });

  it.each(["0.5.16", "0.5.17", "latex"])("only saves %s on confirmation", async (mode) => {
    openShortcutCompatibilityDialog(app, plugin(), saved);
    view.select(mode);
    expect(setShortcutMode).not.toHaveBeenCalled();
    await view.buttons.get("saveButton")!();
    expect(setShortcutMode).toHaveBeenCalledExactlyOnceWith(mode);
    expect(saved).toHaveBeenCalledOnce();
  });

  it.each([["plugin", "pluginResetName"], ["shortcuts", "shortcutResetName"]] as const)(
    "confirms the selected %s reset scope and reports its backup path",
    async (scope, button) => {
      openResetDialog(app, plugin(), scope, saved);
      await view.buttons.get("cancelButton")!();
      expect(resetToDefaults).not.toHaveBeenCalled();
      openResetDialog(app, plugin(), scope, saved);
      await view.buttons.get(button)!();
      expect(resetToDefaults).toHaveBeenCalledExactlyOnceWith(scope);
      expect(view.notice).toHaveBeenCalledWith("noticeResetComplete backup/shortcuts.yaml");
      expect(saved).toHaveBeenCalledOnce();
    },
  );

  it("reports backup failures and leaves the dialog open without refreshing", async () => {
    resetToDefaults.mockRejectedValueOnce(new ShortcutConflict("backup"));
    openResetDialog(app, plugin(), "plugin", saved);
    await view.buttons.get("pluginResetName")!();
    expect(view.notice).toHaveBeenCalledExactlyOnceWith("noticeShortcutBackupFailed");
    expect(view.closed).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
    expect(view.disabled).toHaveBeenLastCalledWith(false);
  });
});
