import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  MediaBackendKind,
  MediaBlobBackend,
  MediaIndex,
  MediaIndexRecord,
} from "./media-store.ts";
import { migrateMediaToOpfs } from "./media-store-migrate.ts";

type FakeBackend = MediaBlobBackend & {
  files: Map<string, Blob>;
  removed: string[];
};

function createBackend(
  kind: MediaBackendKind,
  entries: Record<string, Blob> = {},
  options: { listIds?: boolean; failWrites?: boolean } = {},
): FakeBackend {
  const files = new Map(Object.entries(entries));
  const removed: string[] = [];
  const backend: FakeBackend = {
    kind,
    files,
    removed,
    async read(id) {
      return files.get(id) ?? null;
    },
    async write(id, blob) {
      if (options.failWrites) {
        throw new Error("quota exceeded");
      }
      files.set(id, blob);
    },
    async remove(id) {
      removed.push(id);
      files.delete(id);
    },
  };
  if (options.listIds !== false) {
    backend.listIds = async () => [...files.keys()];
  }
  return backend;
}

function createIndex(records: MediaIndexRecord[] = []) {
  const map = new Map(records.map((record) => [record.id, record]));
  const index: MediaIndex & { map: typeof map } = {
    map,
    async list() {
      return [...map.values()];
    },
    async get(id) {
      return map.get(id) ?? null;
    },
    async put(record) {
      map.set(record.id, record);
    },
    async remove(ids) {
      for (const id of ids) {
        map.delete(id);
      }
    },
  };
  return index;
}

const blob = (text: string) => new Blob([text]);

describe("migrateMediaToOpfs", () => {
  it("does nothing when the IndexedDB store cannot list its ids", async () => {
    const idb = createBackend("idb", { a: blob("aa") }, { listIds: false });
    let opened = false;
    const moved = await migrateMediaToOpfs({
      index: createIndex(),
      idb,
      opfs: async () => {
        opened = true;
        return createBackend("opfs");
      },
    });
    assert.equal(moved, 0);
    assert.equal(opened, false);
    assert.deepEqual(idb.removed, []);
  });

  it("does nothing when IndexedDB is empty", async () => {
    let opened = false;
    const moved = await migrateMediaToOpfs({
      index: createIndex(),
      idb: createBackend("idb"),
      opfs: async () => {
        opened = true;
        return null;
      },
    });
    assert.equal(moved, 0);
    assert.equal(opened, false);
  });

  it("moves files into OPFS, keeping index metadata", async () => {
    const idb = createBackend("idb", { a: blob("aaa"), b: blob("b") });
    const opfs = createBackend("opfs");
    const index = createIndex([
      { id: "a", size: 3, lastUsedAt: 42, sessions: ["s1"], backend: "idb" },
    ]);
    const moved = await migrateMediaToOpfs({
      index,
      idb,
      opfs: async () => opfs,
    });
    assert.equal(moved, 2);
    assert.deepEqual([...opfs.files.keys()].sort(), ["a", "b"]);
    assert.deepEqual(idb.removed.sort(), ["a", "b"]);
    assert.deepEqual(index.map.get("a"), {
      id: "a",
      size: 3,
      lastUsedAt: 42,
      sessions: ["s1"],
      backend: "opfs",
    });
    assert.deepEqual(index.map.get("b"), {
      id: "b",
      size: 1,
      lastUsedAt: 0,
      sessions: [],
      backend: "opfs",
    });
  });

  it("drops IndexedDB copies of files already indexed in OPFS", async () => {
    const idb = createBackend("idb", { a: blob("aa") });
    const opfs = createBackend("opfs");
    const record: MediaIndexRecord = {
      id: "a",
      size: 2,
      lastUsedAt: 7,
      sessions: [],
      backend: "opfs",
    };
    const index = createIndex([record]);
    const moved = await migrateMediaToOpfs({
      index,
      idb,
      opfs: async () => opfs,
    });
    assert.equal(moved, 0);
    assert.deepEqual(idb.removed, ["a"]);
    assert.equal(opfs.files.size, 0);
    assert.deepEqual(index.map.get("a"), record);
  });

  it("without OPFS, indexes only unindexed files as least recently used", async () => {
    const idb = createBackend("idb", { a: blob("aa"), b: blob("bbbb") });
    const recordA: MediaIndexRecord = {
      id: "a",
      size: 2,
      lastUsedAt: 9,
      sessions: ["s"],
      backend: "idb",
    };
    const index = createIndex([recordA]);
    const moved = await migrateMediaToOpfs({
      index,
      idb,
      opfs: async () => null,
    });
    assert.equal(moved, 0);
    assert.deepEqual(idb.removed, []);
    assert.deepEqual(index.map.get("a"), recordA);
    assert.deepEqual(index.map.get("b"), {
      id: "b",
      size: 4,
      lastUsedAt: 0,
      sessions: [],
      backend: "idb",
    });
  });

  it("skips ids whose IndexedDB blob is missing", async () => {
    const idb = createBackend("idb");
    idb.listIds = async () => ["ghost"];
    const opfs = createBackend("opfs");
    const index = createIndex();
    const moved = await migrateMediaToOpfs({
      index,
      idb,
      opfs: async () => opfs,
    });
    assert.equal(moved, 0);
    assert.equal(index.map.size, 0);
    assert.equal(opfs.files.size, 0);
    assert.deepEqual(idb.removed, []);
  });

  it("leaves files in IndexedDB when the OPFS write fails", async () => {
    const idb = createBackend("idb", { a: blob("aa") });
    const opfs = createBackend("opfs", {}, { failWrites: true });
    const index = createIndex([
      { id: "a", size: 2, lastUsedAt: 5, sessions: ["s"], backend: "idb" },
    ]);
    const moved = await migrateMediaToOpfs({
      index,
      idb,
      opfs: async () => opfs,
    });
    assert.equal(moved, 0);
    assert.deepEqual(idb.removed, []);
    assert.equal(idb.files.size, 1);
    assert.deepEqual(index.map.get("a"), {
      id: "a",
      size: 2,
      lastUsedAt: 5,
      sessions: ["s"],
      backend: "idb",
    });
  });
});
