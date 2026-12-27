import { type App, Modal, Notice, Setting } from "obsidian";
import { logAndNotice } from "./errors";
import { t } from "./l10n/locale";
import type ObsidianMathChordsPlugin from "./main";
import { ShortcutConflict } from "./shortcutStore";

const conflictNotices = {
  duplicate: "noticeShortcutInUse",
  stale: "noticeShortcutsChanged",
  unsafe: "noticeShortcutUnsafeEdit",
  backup: "noticeShortcutBackupFailed",
} as const;

export function notifyShortcutFailure(error: unknown, fallback: string): void {
  if (error instanceof ShortcutConflict) {
    new Notice(t(conflictNotices[error.reason]));
  } else {
    logAndNotice(fallback, error);
  }
}

function addDialogActions(
  modal: Modal,
  action: {
    confirm: string;
    destructive?: boolean;
    save: () => Promise<void>;
    failure: string;
    onSaved?: () => void;
  },
): void {
  new Setting(modal.contentEl)
    .addButton((button) => button.setButtonText(t("cancelButton")).onClick(() => modal.close()))
    .addButton((button) => {
      if (action.destructive) button.buttonEl.addClass("mod-warning");
      else button.setCta();
      button.setButtonText(action.confirm).onClick(async () => {
        button.setDisabled(true);
        try {
          await action.save();
        } catch (error) {
          notifyShortcutFailure(error, action.failure);
          button.setDisabled(false);
          return;
        }
        modal.close();
        action.onSaved?.();
      });
    });
}

export function openShortcutCompatibilityDialog(
  app: App,
  plugin: ObsidianMathChordsPlugin,
  onSaved?: () => void,
): void {
  const differences = plugin.shortcutDifferences;
  if (!differences.length) return;
  const modal = new Modal(app);
  const { contentEl } = modal;
  modal.setTitle(t("shortcutCompatibilityName"));
  contentEl.createEl("p", { text: t("shortcutCompatibilityPrompt") });

  // Display literal TeX, including whitespace. Never send these strings to MathJax.
  for (const [index, difference] of differences.entries()) {
    const item = contentEl.createEl("details");
    item.createEl("summary", { text: difference.keys });
    item.createEl("strong", { text: "LaTeX" });
    item.createEl("pre", { text: difference.literal });
    item.createEl("strong", { text: "0.5.16" });
    item.createEl("pre", { text: difference.legacy });
    item.createEl("strong", { text: "0.5.17" });
    item.createEl("pre", { text: difference.current });
    item.open = index === 0;
  }

  let selected = plugin.shortcutMode;
  new Setting(contentEl)
    .setName(t("shortcutModeName"))
    .setDesc(t("shortcutCompatibilityDesc"))
    .addDropdown((dropdown) => dropdown
      .addOption("latex", "LaTeX")
      .addOption("0.5.16", "0.5.16")
      .addOption("0.5.17", "0.5.17")
      .setValue(selected)
      .onChange((choice) => {
        if (choice === "latex" || choice === "0.5.16" || choice === "0.5.17") selected = choice;
      }));
  addDialogActions(modal, {
    confirm: t("saveButton"),
    save: () => plugin.setShortcutMode(selected),
    failure: t("noticeCouldNotSaveSettings"),
    onSaved,
  });
  modal.open();
}

export function openResetDialog(
  app: App,
  plugin: ObsidianMathChordsPlugin,
  scope: "shortcuts" | "plugin",
  onSaved: () => void,
): void {
  const modal = new Modal(app);
  const title = t(scope === "shortcuts" ? "shortcutResetName" : "pluginResetName");
  modal.setTitle(title);
  modal.contentEl.createEl("p", {
    text: t(scope === "shortcuts" ? "shortcutResetDesc" : "pluginResetDesc"),
  });
  modal.contentEl.createEl("p", {
    cls: "obsidian-math-chords-confirm-description",
    text: t("resetBackupNote"),
  });
  addDialogActions(modal, {
    confirm: title,
    destructive: true,
    save: async () => {
      const path = await plugin.resetToDefaults(scope);
      new Notice(t("noticeResetComplete", path), 10_000);
    },
    failure: t("noticeResetFailed"),
    onSaved,
  });
  modal.open();
}
