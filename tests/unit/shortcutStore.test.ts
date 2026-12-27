import { describe, expect, it, vi } from "vitest";
import { ShortcutStore } from "../../src/shortcutStore";
import { DEFAULT_SHORTCUTS } from "../../src/defaults";
import type { ShortcutCompatibility } from "../../src/shortcutCompatibility";

vi.mock("obsidian", async () => ({
  parseYaml: (await import("yaml")).parse,
}));

function fixture(initial: string | null = null) {
  let file = initial;
  let saved: ShortcutCompatibility | null = null;
  const write = vi.fn(async (text: string) => { file = text; });
  const create = () => new ShortcutStore(async () => file, write, async (value) => { saved = value; });
  const readCompatibility = () => saved;
  const restart = async () => {
    const store = create();
    await store.reload(readCompatibility);
    return store;
  };
  return { store: create(), write, restart, readCompatibility, read: () => file, replaceFile: (text: string | null) => { file = text; } };
}

const alpha = { keys: "Control+Alt+Z", command: "\\alpha" };
const beta = { keys: "Control+Alt+Y", command: "\\beta" };

describe("shortcut persistence", () => {
  it("queues changes against the latest saved map, even across a reload", async () => {
    const { store } = fixture();
    await store.reload();
    await Promise.all([store.change(null, alpha), store.reload(), store.change(null, beta)]);
    await store.reload();
    expect(store.entries.get("ctrl+alt+z")).toMatchObject(alpha);
    expect(store.entries.get("ctrl+alt+y")).toMatchObject(beta);
  });

  it("rejects canonical collisions on add and rename without deleting either entry", async () => {
    const { store, write } = fixture();
    await store.reload();
    await store.change(null, alpha);
    await store.change(null, beta);
    const collision = { keys: "alt+Ctrl+Z", command: "different" };
    write.mockClear();
    for (const original of [null, store.entries.get("ctrl+alt+y")!]) {
      await expect(store.change(original, collision)).rejects.toMatchObject({ reason: "duplicate" });
    }
    expect(write).not.toHaveBeenCalled();
    expect(store.entries.get("ctrl+alt+z")).toMatchObject(alpha);
    expect(store.entries.get("ctrl+alt+y")).toMatchObject(beta);
  });

  it("never replaces externally changed, missing or unreadable YAML with stale settings", async () => {
    const { store, write, replaceFile } = fixture();
    await store.reload();
    write.mockClear();
    replaceFile(null);
    await expect(store.change(null, alpha)).rejects.toMatchObject({ reason: "stale" });
    replaceFile("invalid YAML");
    await expect(store.change(null, alpha)).rejects.toMatchObject({ reason: "stale" });
    await expect(store.reload()).rejects.toThrow();
    await expect(store.change(null, beta)).rejects.toMatchObject({ reason: "stale" });
    expect(write).not.toHaveBeenCalled();
  });

  it("preserves the last successful edit on stale deletion or failed save and allows retry", async () => {
    const { store, write } = fixture();
    await store.reload();
    await store.change(null, alpha);
    const original = store.entries.get("ctrl+alt+z")!;
    const updated = { ...alpha, command: "updated" };
    await store.change(original, updated);
    await expect(store.change(original, null)).rejects.toMatchObject({ reason: "stale" });
    write.mockRejectedValueOnce(new Error("write failed"));
    const current = store.entries.get("ctrl+alt+z")!;
    await expect(store.change(current, beta)).rejects.toThrow("write failed");
    expect(store.entries.get("ctrl+alt+z")).toMatchObject(updated);
    await store.change(current, beta);
    expect(store.entries.get("ctrl+alt+y")).toMatchObject(beta);
    expect(store.entries.has("ctrl+alt+z")).toBe(false);
  });
});

describe("authoritative shortcut files", () => {
  it.each(["", "# no bindings\r\n", "[]\n", "- keys: F\n  command: custom\n"])(
    "leaves existing catalogs untouched on startup and reload: %j", async (text) => {
      const f = fixture(text);
      const store = await f.restart();
      await store.reload();
      expect(f.write).not.toHaveBeenCalled();
      expect(f.read()).toBe(text);
      expect(store.entries.size).toBe(text.startsWith("-") ? 1 : 0);
    },
  );

  it("remembers default deletions across edits and restarts, then adds only missing keys on request", async () => {
    const f = fixture();
    const store = await f.restart();
    expect(f.read()).toContain("command: '\\frac{$$}{}'");
    await store.change(store.entries.get("s")!, null);
    await store.change(store.entries.get("f")!, { keys: "F", command: "\\dfrac{$$}{2}" });
    await store.change(null, alpha);
    const after = await f.restart();
    expect(after.entries.has("s")).toBe(false);
    const before = f.read()!;
    expect(await after.mergeDefaults()).toBe(1);
    expect(f.read()!.startsWith(before.trimEnd())).toBe(true);
    expect(after.entries.get("f")?.command).toBe("\\dfrac{$$}{2}");
    expect(after.entries.get("s")?.command).toBe("\\sqrt{$$}");
    expect(after.entries.get("ctrl+alt+z")).toMatchObject(alpha);
    expect(await after.mergeDefaults()).toBe(0);
  });

  it("keeps raw formatting and unrelated fields when changing only a label", async () => {
    const source = "\uFEFF# 用户\r\n- keys:   'F' # custom\r\n  command: \"\\\\frac{$$}{}\"\r\n  name: Old # keep\r\n  extra: 42\r\n";
    const f = fixture(source);
    const store = await f.restart();
    const old = store.entries.get("f")!;
    await store.change(old, { ...old, name: "New" });
    expect(f.read()).toBe(source.replace("Old", "New"));
    await store.change(store.entries.get("f")!, null);
    const empty = await f.restart();
    expect(empty.entries.size).toBe(0);
    expect(f.read()).toContain("# 用户");
    expect(f.read()).toContain("# keep");
  });

  it("refuses an edit if an alias would silently change another binding", async () => {
    const f = fixture("- keys: A\n  command: &cmd value\n- keys: B\n  command: *cmd\n");
    const store = await f.restart();
    await expect(store.change(store.entries.get("a")!, { keys: "A", command: "other" }))
      .rejects.toMatchObject({ reason: "unsafe" });
    expect(f.write).not.toHaveBeenCalled();
    expect(store.entries.get("b")?.command).toBe("value");
  });
});

describe("versioned interpretation of existing TeX", () => {
  const raw = "a\\\\b\\\\\\frac{1}{2}";
  const source = "# original\n- keys: A\n  command: '" + raw + "'\n  name: Demo\n";
  it("shows the old interpretations, but does not rewrite or silently convert anything", async () => {
    const f = fixture(source);
    const store = await f.restart();
    expect(store.entries.get("a")?.command).toBe(raw);
    expect(store.differences).toEqual([{ keys: "A", literal: raw, legacy: "a\\b\\frac{1}{2}", current: raw }]);
    await store.selectMode("0.5.16");
    expect((await f.restart()).entries.get("a")?.command).toBe("a\\b\\frac{1}{2}");
    await store.selectMode("0.5.17");
    expect((await f.restart()).entries.get("a")?.command).toBe(raw);
    await store.selectMode("latex");
    expect(f.read()).toBe(source);
    expect(f.write).not.toHaveBeenCalled();
  });

  it("uses the newly saved mode when reload is requested during a selection", async () => {
    const f = fixture(source);
    const store = await f.restart();
    await Promise.all([store.selectMode("0.5.16"), store.reload(f.readCompatibility)]);
    expect(store.entries.get("a")?.command).toBe("a\\b\\frac{1}{2}");
    expect((await f.restart()).entries.get("a")?.command).toBe("a\\b\\frac{1}{2}");
    expect(f.write).not.toHaveBeenCalled();
  });

  it("preserves a legacy command on rename and never applies the choice to new or edited commands", async () => {
    const f = fixture(source);
    const store = await f.restart();
    await store.selectMode("0.5.16");
    const old = store.entries.get("a")!;
    await store.change(old, { ...old, keys: "B", name: "Renamed" });
    expect(f.read()).toContain("command: '" + raw + "'");
    await store.change(null, { keys: "C", command: raw });
    const after = await f.restart();
    expect(after.entries.get("b")?.command).toBe(old.command);
    expect(after.entries.get("c")?.command).toBe(raw);
    const changed = "\\\\\\frac{3}{4}";
    await after.change(after.entries.get("b")!, { keys: "B", name: "Renamed", command: changed });
    expect((await f.restart()).entries.get("b")?.command).toBe(changed);
    expect(after.differences).toHaveLength(0);
  });

  it("reads newly handwritten commands literally even when an old choice exists", async () => {
    const f = fixture(source);
    const store = await f.restart();
    await store.selectMode("0.5.16");
    const edited = source.replace(raw, "\\\\foo");
    f.replaceFile(edited);
    await store.reload();
    expect(store.differences).toHaveLength(0);
    expect(store.entries.get("a")?.command).toBe("\\\\foo");
    expect(f.read()).toBe(edited);
  });

  it.each([1, 2, 3, 4])("round-trips a run of %i backslashes verbatim in new YAML", async (n) => {
    const f = fixture("[]");
    const store = await f.restart();
    const command = "\\".repeat(n) + "frac{$$}{}";
    await store.change(null, { keys: "F", command });
    expect(f.read()).toContain("'" + command + "'");
    expect((await f.restart()).entries.get("f")?.command).toBe(command);
  });
});

describe("explicit reset", () => {
  const source = "# mine\n- keys: F\n  command: custom\n";
  it("backs up before replacing the catalog and clears obsolete compatibility choices", async () => {
    const f = fixture(source);
    const store = await f.restart();
    const persist = vi.fn(async () => {});
    const path = await store.reset(async text => {
      expect(text).toBe(source);
      expect(f.write).not.toHaveBeenCalled();
      return "snapshot";
    }, persist);
    expect(path).toBe("snapshot");
    expect(persist).toHaveBeenCalledWith({ mode: null, bindings: [] });
    expect(store.entries.size).toBe(DEFAULT_SHORTCUTS.length);
    expect(store.entries.get("f")?.command).toBe("\\frac{$$}{}");
  });

  it("aborts on backup failure and restores the exact original file if saving settings fails", async () => {
    const f = fixture(source);
    const store = await f.restart();
    const fail = async () => { throw new Error("disk full"); };
    await expect(store.reset(fail, fail)).rejects.toMatchObject({ reason: "backup" });
    expect(f.write).not.toHaveBeenCalled();
    await expect(store.reset(async () => "backup", fail)).rejects.toThrow("disk full");
    expect(f.read()).toBe(source);
    expect(store.entries.get("f")?.command).toBe("custom");
  });
});
