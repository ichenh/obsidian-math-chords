import { describe, expect, it, vi } from "vitest";
import { ShortcutStore } from "../../src/shortcutStore";

vi.mock("obsidian", () => ({
  parseYaml: (text: string) => JSON.parse(text) as unknown,
  stringifyYaml: (data: unknown) => JSON.stringify(data),
}));

function fixture() {
  let file: string | null = null;
  const write = vi.fn(async (text: string) => { file = text; });
  const store = new ShortcutStore(async () => file, write);
  return { store, write, replaceFile: (text: string | null) => { file = text; } };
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
