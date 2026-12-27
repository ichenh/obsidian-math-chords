import type { DataAdapter } from "obsidian";

type BackupAdapter = Pick<DataAdapter, "exists" | "read" | "write" | "mkdir">;

async function readOptional(adapter: BackupAdapter, path: string): Promise<string | null> {
  return (await adapter.exists(path)) ? adapter.read(path) : null;
}

/** Back up the exact source text before a reset, including any formatting or BOM. */
export async function backupShortcutSettings(
  adapter: BackupAdapter,
  pluginDir: string,
  expectedYaml: string | null,
): Promise<string> {
  const dir = pluginDir.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!dir || dir.includes(":") || dir.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("A vault-relative plugin directory is required.");
  }

  const yaml = await readOptional(adapter, `${dir}/shortcuts.yaml`);
  if (yaml !== expectedYaml) throw new Error("Shortcuts changed before the backup.");
  const files = [
    ["shortcuts.yaml", yaml],
    ["data.json", await readOptional(adapter, `${dir}/data.json`)],
  ] as const;

  const root = `${dir}/backups`;
  if (!(await adapter.exists(root))) await adapter.mkdir(root);
  // The adapter has no exclusive-create flag. Separate simultaneous clients
  // even when their clocks agree, and refuse any existing target.
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = `${root}/${timestamp}-${crypto.randomUUID().slice(0, 8)}`;
  if (await adapter.exists(backup)) throw new Error("Backup directory already exists.");
  await adapter.mkdir(backup);
  for (const [name, text] of files) {
    if (text === null) continue;
    const path = `${backup}/${name}`;
    if (await adapter.exists(path)) throw new Error("Backup file already exists.");
    await adapter.write(path, text);
  }

  // Verify all copies after both writes. A missing source must stay missing.
  for (const [name, text] of files) {
    if (await readOptional(adapter, `${backup}/${name}`) !== text) {
      throw new Error(`Backup verification failed for ${name}.`);
    }
  }
  for (const [name, text] of files) {
    if (await readOptional(adapter, `${dir}/${name}`) !== text) {
      throw new Error(`${name} changed during the backup.`);
    }
  }
  return backup;
}
