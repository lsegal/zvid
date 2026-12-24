import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { IDBFactory } from "fake-indexeddb";
import {
  createSessionLibraryId,
  createSessionLibraryStore,
  formatSessionTime,
  getDuplicateName,
  getSessionLibraryName,
  getSessionLibraryStore,
  type SessionLibraryEntry,
  sortSessionLibrary,
} from "./session-library.ts";

function entry(
  id: string,
  overrides: Partial<SessionLibraryEntry> = {},
): SessionLibraryEntry {
  return {
    id,
    name: id,
    createdAt: 1,
    updatedAt: 1,
    clipCount: 0,
    payload: `payload-${id}`,
    ...overrides,
  };
}

describe("session library store", () => {
  it("lists nothing before anything is saved", async () => {
    const store = createSessionLibraryStore(new IDBFactory());

    assert.deepEqual(await store.list(), []);
    assert.equal(await store.get("missing"), null);
    store.close();
  });

  it("keeps every entry, newest first, without their payloads", async () => {
    const store = createSessionLibraryStore(new IDBFactory());
    await store.put(entry("a", { updatedAt: 10 }));
    await store.put(entry("b", { updatedAt: 30 }));
    await store.put(entry("c", { updatedAt: 20 }));

    const listed = await store.list();
    assert.deepEqual(
      listed.map((item) => item.id),
      ["b", "c", "a"],
    );
    assert.equal("payload" in (listed[0] ?? {}), false);
    assert.equal((await store.get("c"))?.payload, "payload-c");
    store.close();
  });

  it("persists entries across store instances", async () => {
    const factory = new IDBFactory();
    const first = createSessionLibraryStore(factory);
    await first.put(entry("kept"));
    first.close();

    const second = createSessionLibraryStore(factory);
    assert.deepEqual(
      (await second.list()).map((item) => item.id),
      ["kept"],
    );
    second.close();
  });

  it("updates an entry in place and reports a missing one", async () => {
    const store = createSessionLibraryStore(new IDBFactory());
    await store.put(entry("a", { name: "Old", updatedAt: 5 }));

    assert.equal(await store.update("a", { name: "New" }), true);
    assert.equal(await store.update("gone", { name: "New" }), false);

    const updated = await store.get("a");
    assert.equal(updated?.name, "New");
    assert.equal(updated?.updatedAt, 5);
    assert.equal(updated?.payload, "payload-a");
    assert.equal(await store.get("gone"), null);
    store.close();
  });

  it("deletes only the given entry", async () => {
    const store = createSessionLibraryStore(new IDBFactory());
    await store.put(entry("a"));
    await store.put(entry("b"));

    await store.delete("a");

    assert.deepEqual(
      (await store.list()).map((item) => item.id),
      ["b"],
    );
    store.close();
  });
});

describe("default session library store", () => {
  it("is shared and stores in the global IndexedDB", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      value: new IDBFactory(),
    });
    try {
      const store = getSessionLibraryStore();
      assert.equal(getSessionLibraryStore(), store);

      await store.put(entry("global"));
      assert.equal((await store.get("global"))?.payload, "payload-global");
      store.close();
    } finally {
      if (original) {
        Object.defineProperty(globalThis, "indexedDB", original);
      } else {
        Reflect.deleteProperty(globalThis, "indexedDB");
      }
    }
  });
});

describe("session library names", () => {
  it("creates distinct session ids", () => {
    const first = createSessionLibraryId();
    const second = createSessionLibraryId();

    assert.match(first, /^session-[0-9a-f-]{36}$/);
    assert.notEqual(first, second);
  });

  it("names an entry after its session, without the file extension", () => {
    assert.equal(getSessionLibraryName("Live Set.lvp"), "Live Set");
    assert.equal(getSessionLibraryName("Song.ZVD"), "Song");
    assert.equal(getSessionLibraryName("  Demo  "), "Demo");
    assert.equal(getSessionLibraryName(""), "Untitled Session");
    assert.equal(getSessionLibraryName(null), "Untitled Session");
  });

  it("numbers duplicates past names in use", () => {
    assert.equal(getDuplicateName("Demo", ["Demo"]), "Demo copy");
    assert.equal(
      getDuplicateName("Demo", ["Demo", "Demo copy"]),
      "Demo copy 2",
    );
    assert.equal(
      getDuplicateName("Demo", ["Demo copy", "Demo copy 2"]),
      "Demo copy 3",
    );
  });

  it("sorts newest first", () => {
    assert.deepEqual(
      sortSessionLibrary([
        { id: "old", updatedAt: 1 },
        { id: "new", updatedAt: 3 },
        { id: "mid", updatedAt: 2 },
      ]).map((item) => item.id),
      ["new", "mid", "old"],
    );
  });
});

describe("formatSessionTime", () => {
  const now = Date.UTC(2026, 9, 3, 12);

  it("reads recent times relative to now", () => {
    assert.equal(formatSessionTime(now - 10_000, now), "Just now");
    assert.equal(formatSessionTime(now - 5 * 60_000, now), "5 minutes ago");
    assert.equal(formatSessionTime(now - 3 * 3_600_000, now), "3 hours ago");
    assert.equal(formatSessionTime(now - 86_400_000, now), "Yesterday");
    assert.equal(formatSessionTime(now - 3 * 86_400_000, now), "3 days ago");
  });

  it("reads older times as a date", () => {
    assert.equal(
      formatSessionTime(Date.UTC(2026, 8, 1, 12), now),
      "Sep 1, 2026",
    );
  });
});
