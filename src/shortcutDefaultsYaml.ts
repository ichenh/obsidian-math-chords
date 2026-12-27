import { DEFAULT_SHORTCUTS } from "./defaults";
import { formatShortcutCommand } from "./shortcutYamlEdits";

/** Only new installations and an explicit reset receive a fresh catalog. */
export function defaultShortcutsYaml(): string {
  const entries = DEFAULT_SHORTCUTS.map((shortcut) => {
    const fields = [
      `- keys: ${JSON.stringify(shortcut.keys)}`,
      `  command: ${formatShortcutCommand(shortcut.command)}`,
    ];
    if (shortcut.name) fields.push(`  name: ${JSON.stringify(shortcut.name)}`);
    if (shortcut.group) fields.push(`  group: ${JSON.stringify(shortcut.group)}`);
    return fields.join("\n");
  });
  return entries.join("\n\n") + "\n";
}
