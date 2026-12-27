import { describe, expect, it, vi } from "vitest";
import { backupShortcutSettings } from "../../src/shortcutBackup";

const plugin = ".custom/plugins/math-chords";
const yamlPath = `${plugin}/shortcuts.yaml`;
const dataPath = `${plugin}/data.json`;
const yaml = "\uFEFF# 用户模板\r\n- keys: 'F'  # keep me\r\n  command: '\\frac{$$}{}'\r\n\r\n";
const json = '\uFEFF{ "leaderKey": "Alt+X", "formulaPanelTemplates": [] }\n ';

function fixture() {
  const files = new Map([[yamlPath, yaml], [dataPath, json]]);
  const dirs = new Set<string>();
  const adapter = {
    exists: vi.fn(async (path: string) => files.has(path) || dirs.has(path)),
    mkdir: vi.fn(async (path: string) => { dirs.add(path); }),
    read: vi.fn(async (path: string) => {
      const text = files.get(path);
      if (text === undefined) throw new Error("missing file");
      return text;
    }),
    write: vi.fn(async (path: string, text: string) => { files.set(path, text); }),
  };
  return { adapter, files, dirs };
}

describe("backupShortcutSettings", () => {
  it("keeps two distinct backups of the exact files in the actual plugin directory", async () => {
    const { adapter, files, dirs } = fixture();
    const first = await backupShortcutSettings(adapter, plugin + "/", yaml);
    const second = await backupShortcutSettings(adapter, plugin, yaml);
    expect(first).not.toBe(second);
    for (const path of [first, second]) {
      expect(path.startsWith(plugin + "/backups/")).toBe(true);
      expect(path).not.toContain(":");
      expect(dirs.has(path)).toBe(true);
      expect(files.get(path + "/data.json")).toBe(json);
      expect(files.get(path + "/shortcuts.yaml")).toBe(yaml);
    }
    expect(adapter.write).toHaveBeenCalledTimes(4);
    expect(files.get(yamlPath)).toBe(yaml);
    expect(files.get(dataPath)).toBe(json);
  });

  it("distinguishes empty files from absent files", async () => {
    const { adapter, files } = fixture();
    files.delete(dataPath);
    files.set(yamlPath, "");
    const first = await backupShortcutSettings(adapter, plugin, "");
    expect(files.has(first + "/data.json")).toBe(false);
    expect(files.get(first + "/shortcuts.yaml")).toBe("");
    files.delete(yamlPath);
    files.set(dataPath, json);
    const second = await backupShortcutSettings(adapter, plugin, null);
    expect(files.has(second + "/shortcuts.yaml")).toBe(false);
    expect(files.get(second + "/data.json")).toBe(json);
  });

  it("refuses stale files before creating any backup", async () => {
    const { adapter } = fixture();
    await expect(backupShortcutSettings(adapter, plugin, "older")).rejects.toThrow(/changed/);
    expect(adapter.mkdir).not.toHaveBeenCalled();
    expect(adapter.write).not.toHaveBeenCalled();
  });

  it("never writes into a pre-existing backup directory", async () => {
    const { adapter } = fixture();
    adapter.exists.mockResolvedValue(true);
    await expect(backupShortcutSettings(adapter, plugin, yaml)).rejects.toThrow(/already exists/);
    expect(adapter.write).not.toHaveBeenCalled();
  });

  it("rejects a corrupted copy without rewriting the original", async () => {
    const { adapter, files } = fixture();
    adapter.write.mockImplementationOnce(async (path) => { files.set(path, yaml.trim()); });
    await expect(backupShortcutSettings(adapter, plugin, yaml)).rejects.toThrow(/verification/);
    expect(files.get(yamlPath)).toBe(yaml);
  });

  it.each([yamlPath, dataPath])("detects a concurrent edit of %s", async (source) => {
    const { adapter, files } = fixture();
    adapter.write.mockImplementationOnce(async (path, text) => {
      files.set(path, text);
      files.set(source, "external edit");
    });
    await expect(backupShortcutSettings(adapter, plugin, yaml)).rejects.toThrow(/changed/);
    expect(files.get(source)).toBe("external edit");
  });

  it("propagates storage errors without touching the original files", async () => {
    const { adapter, files } = fixture();
    adapter.write.mockRejectedValueOnce(new Error("storage full"));
    await expect(backupShortcutSettings(adapter, plugin, yaml)).rejects.toThrow("storage full");
    expect(files.size).toBe(2);
  });

  it.each(["", "../vault", "/external", "D:\\folder"])("rejects an invalid path '%s'", async (dir) => {
    const { adapter } = fixture();
    await expect(backupShortcutSettings(adapter, dir, yaml)).rejects.toThrow(/vault-relative/);
    expect(adapter.exists).not.toHaveBeenCalled();
  });
});
