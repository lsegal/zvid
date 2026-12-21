import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMediaStore, type MediaIndexRecord } from "./media-store.ts";
import {
  createOpfsMediaBackend,
  createOpfsMediaWorkerClient,
  type OpfsDirectoryHandle,
  type OpfsFileHandle,
  type OpfsMediaSupport,
  type OpfsMediaWorkerPort,
  type OpfsWritable,
  openOpfsMediaBackend,
  selectOpfsMediaWriteMode,
  writeWithWorker,
  writeWithWritable,
} from "./opfs-media.ts";
import type {
  OpfsMediaWorkerRequest,
  OpfsMediaWorkerResponse,
} from "./opfs-media.worker.ts";
import {
  type OpfsSyncAccessHandle,
  type OpfsSyncDirectoryHandle,
  writeWithSyncAccessHandle,
} from "./opfs-sync-write.ts";
import { isQuotaExceededError } from "./storage-manager.ts";

function notFound() {
  return Object.assign(new Error("missing"), { name: "NotFoundError" });
}

// An in-memory OPFS directory whose files can only be written with sync
// access handles, as in a browser without main-thread `createWritable`.
function createSyncDirectory(
  options: {
    failAt?: number;
    asyncMethods?: boolean;
    writeLimit?: number;
  } = {},
) {
  const files = new Map<string, Uint8Array>();
  const wrap = <T>(value: T) =>
    options.asyncMethods ? Promise.resolve(value) : value;
  const directory: OpfsSyncDirectoryHandle & OpfsDirectoryHandle = {
    async getDirectoryHandle() {
      return directory;
    },
    async getFileHandle(name: string, handleOptions?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!handleOptions?.create) {
          throw notFound();
        }
        files.set(name, new Uint8Array());
      }
      return {
        async getFile() {
          const bytes = files.get(name);
          if (!bytes) {
            throw notFound();
          }
          return new File([bytes.slice()], name);
        },
        async createWritable(): Promise<never> {
          throw new TypeError("createWritable is not a function");
        },
        async createSyncAccessHandle(): Promise<OpfsSyncAccessHandle> {
          let open = true;
          return {
            write(buffer, { at }) {
              assert.ok(open);
              if (options.failAt !== undefined && at >= options.failAt) {
                throw Object.assign(new Error("full"), {
                  name: "QuotaExceededError",
                });
              }
              // A short write, as a real handle may make, stores only the
              // first `writeLimit` bytes and reports that count.
              if (options.writeLimit !== undefined) {
                buffer = buffer.subarray(0, options.writeLimit);
              }
              const current = files.get(name) ?? new Uint8Array();
              const next = new Uint8Array(
                Math.max(current.byteLength, at + buffer.byteLength),
              );
              next.set(current);
              next.set(buffer, at);
              files.set(name, next);
              return wrap(buffer.byteLength);
            },
            truncate(size) {
              files.set(
                name,
                (files.get(name) ?? new Uint8Array()).slice(0, size),
              );
              return wrap(undefined);
            },
            flush: () => wrap(undefined),
            close() {
              open = false;
              return wrap(undefined);
            },
          };
        },
      };
    },
    async removeEntry(name: string) {
      if (!files.delete(name)) {
        throw notFound();
      }
    },
  };
  return { directory, files };
}

// A stand-in for the OPFS media worker that runs its writes in-process.
function createFakeWorker(
  directory: OpfsSyncDirectoryHandle,
  supported = true,
) {
  let terminated = false;
  const port: OpfsMediaWorkerPort = {
    onmessage: null,
    onerror: null,
    postMessage(request: OpfsMediaWorkerRequest) {
      const reply = (response: OpfsMediaWorkerResponse) =>
        port.onmessage?.({ data: response } as MessageEvent);
      const run =
        request.type === "probe"
          ? Promise.resolve({ supported })
          : writeWithSyncAccessHandle(
              directory,
              request.name,
              request.blob,
            ).then(() => ({}));
      run.then(
        (result) => reply({ id: request.id, ok: true, ...result }),
        (error: Error) =>
          reply({
            id: request.id,
            ok: false,
            error: error.message,
            errorName: error.name,
          }),
      );
    },
    terminate() {
      terminated = true;
    },
  };
  return { port, terminated: () => terminated };
}

function support(overrides: Partial<OpfsMediaSupport> = {}): OpfsMediaSupport {
  return {
    directory: true,
    writable: true,
    syncAccessWorker: async () => true,
    ...overrides,
  };
}

describe("OPFS media backend selection", () => {
  it("writes from the main thread when createWritable is available", async () => {
    let probed = false;
    const mode = await selectOpfsMediaWriteMode(
      support({
        syncAccessWorker: async () => {
          probed = true;
          return true;
        },
      }),
    );
    assert.equal(mode, "writable");
    assert.equal(probed, false);
  });

  it("uses the sync access handle worker without createWritable", async () => {
    assert.equal(
      await selectOpfsMediaWriteMode(support({ writable: false })),
      "sync-worker",
    );
  });

  it("falls back to IndexedDB when neither is available", async () => {
    assert.equal(
      await selectOpfsMediaWriteMode(
        support({ writable: false, syncAccessWorker: async () => false }),
      ),
      null,
    );
    assert.equal(
      await selectOpfsMediaWriteMode(
        support({
          writable: false,
          syncAccessWorker: () => Promise.reject(new Error("no worker")),
        }),
      ),
      null,
    );
  });

  it("falls back to IndexedDB without OPFS", async () => {
    assert.equal(
      await selectOpfsMediaWriteMode(support({ directory: false })),
      null,
    );
  });
});

describe("sync access handle writes", () => {
  for (const asyncMethods of [false, true]) {
    it(`streams the blob into the file (${asyncMethods ? "async" : "sync"} handle methods)`, async () => {
      const { directory, files } = createSyncDirectory({ asyncMethods });
      files.set("a", new TextEncoder().encode("a much longer old file"));
      await writeWithSyncAccessHandle(directory, "a", new Blob(["new"]));
      assert.equal(new TextDecoder().decode(files.get("a")), "new");
    });
  }

  it("keeps writing after short writes until the chunk is stored", async () => {
    const { directory, files } = createSyncDirectory({ writeLimit: 2 });
    await writeWithSyncAccessHandle(directory, "a", new Blob(["abcde"]));
    assert.equal(new TextDecoder().decode(files.get("a")), "abcde");
  });

  it("fails and removes the file when a write makes no progress", async () => {
    const { directory, files } = createSyncDirectory({ writeLimit: 0 });
    await assert.rejects(
      writeWithSyncAccessHandle(directory, "a", new Blob(["abc"])),
      /OPFS write made no progress/,
    );
    assert.equal(files.has("a"), false);
  });

  it("removes the partial file when a write fails", async () => {
    const { directory, files } = createSyncDirectory({ failAt: 0 });
    await assert.rejects(
      writeWithSyncAccessHandle(directory, "a", new Blob(["abc"])),
      (error) => isQuotaExceededError(error),
    );
    assert.equal(files.has("a"), false);
  });
});

describe("OPFS media through the sync access handle worker", () => {
  function setup(options: { failAt?: number } = {}) {
    const { directory, files } = createSyncDirectory(options);
    const worker = createFakeWorker(directory);
    const client = createOpfsMediaWorkerClient(worker.port);
    const opfs = createOpfsMediaBackend(directory, writeWithWorker(client));
    const idbBlobs = new Map<string, Blob>();
    const records = new Map<string, MediaIndexRecord>();
    const store = createMediaStore({
      index: {
        list: async () => [...records.values()],
        get: async (id) => records.get(id) ?? null,
        put: async (record) => {
          records.set(record.id, { ...record });
        },
        remove: async (ids) => {
          for (const id of ids) {
            records.delete(id);
          }
        },
      },
      idb: {
        kind: "idb",
        read: async (id) => idbBlobs.get(id) ?? null,
        write: async (id, blob) => {
          idbBlobs.set(id, blob);
        },
        remove: async (id) => {
          idbBlobs.delete(id);
        },
        listIds: async () => [...idbBlobs.keys()],
      },
      opfs: async () => opfs,
      estimate: async () => null,
    });
    return { client, files, idbBlobs, records, store };
  }

  it("probes the worker for sync access handle support", async () => {
    const { directory } = createSyncDirectory();
    const supported = createOpfsMediaWorkerClient(
      createFakeWorker(directory, true).port,
    );
    const unsupported = createOpfsMediaWorkerClient(
      createFakeWorker(directory, false).port,
    );
    assert.equal(await supported.probe(), true);
    assert.equal(await unsupported.probe(), false);
  });

  it("caches new media in OPFS", async () => {
    const test = setup();
    assert.deepEqual(await test.store.put("clip/1", new Blob(["hello"])), {
      status: "cached",
    });
    assert.equal(test.records.get("clip/1")?.backend, "opfs");
    assert.equal(test.idbBlobs.size, 0);
    assert.equal(new TextDecoder().decode(test.files.get("clip%2F1")), "hello");
    assert.equal(await (await test.store.get("clip/1"))?.text(), "hello");
    assert.equal(await test.store.backend(), "opfs");
  });

  it("migrates IndexedDB media into OPFS", async () => {
    const test = setup();
    test.idbBlobs.set("legacy", new Blob(["old bytes"]));
    assert.equal(await test.store.migrate(), 1);
    assert.equal(test.idbBlobs.size, 0);
    assert.equal(test.records.get("legacy")?.backend, "opfs");
    assert.equal(await (await test.store.get("legacy"))?.text(), "old bytes");
  });

  it("keeps the quota error name from the worker", async () => {
    const test = setup({ failAt: 0 });
    await assert.rejects(test.client.write("a", new Blob(["abc"])), (error) =>
      isQuotaExceededError(error),
    );
    assert.deepEqual(await test.store.put("a", new Blob(["abc"])), {
      status: "skipped",
      reason: "quota",
    });
  });

  it("fails pending writes when the worker stops", async () => {
    let terminated = false;
    const client = createOpfsMediaWorkerClient({
      onmessage: null,
      onerror: null,
      postMessage() {},
      terminate() {
        terminated = true;
      },
    });
    const write = client.write("a", new Blob(["abc"]));
    client.terminate();
    await assert.rejects(write, /stopped/);
    assert.equal(terminated, true);
  });
});

// A directory whose file handles write through main-thread writables. Each
// handle method can be replaced to inject failures.
function createWritableDirectory(
  overrides: Partial<OpfsDirectoryHandle> = {},
  writableOptions: { failWrite?: boolean; failAbort?: boolean } = {},
) {
  const files = new Map<string, Uint8Array>();
  const aborted: unknown[] = [];
  const directoryRequests: string[] = [];
  const directory: OpfsDirectoryHandle = {
    async getDirectoryHandle(name) {
      directoryRequests.push(name);
      return directory;
    },
    async getFileHandle(name, options): Promise<OpfsFileHandle> {
      if (!files.has(name) && !options?.create) {
        throw notFound();
      }
      return {
        async getFile() {
          return new File(
            [(files.get(name) ?? new Uint8Array()).slice()],
            name,
          );
        },
        async createWritable() {
          const chunks: Uint8Array[] = [];
          const stream = new WritableStream<Uint8Array>({
            write(chunk) {
              if (writableOptions.failWrite) {
                throw new Error("write failed");
              }
              chunks.push(chunk);
            },
            close() {
              files.set(name, new Uint8Array(Buffer.concat(chunks)));
            },
          });
          return Object.assign(stream, {
            async abort(reason?: unknown) {
              aborted.push(reason);
              if (writableOptions.failAbort) {
                throw new Error("abort failed");
              }
            },
          }) as OpfsWritable;
        },
      };
    },
    async removeEntry(name) {
      if (!files.delete(name)) {
        throw notFound();
      }
    },
    ...overrides,
  };
  return { directory, files, aborted, directoryRequests };
}

describe("OPFS media writes with main-thread writables", () => {
  it("streams the blob into the file", async () => {
    const { directory, files } = createWritableDirectory();
    await writeWithWritable(directory, "a", new Blob(["hello"]));
    assert.equal(new TextDecoder().decode(files.get("a")), "hello");
  });

  for (const failAbort of [false, true]) {
    it(`aborts the writable and rethrows when the stream fails${failAbort ? " (abort also fails)" : ""}`, async () => {
      const { directory, files, aborted } = createWritableDirectory(
        {},
        { failWrite: true, failAbort },
      );
      await assert.rejects(
        writeWithWritable(directory, "a", new Blob(["hello"])),
        /write failed/,
      );
      assert.equal(aborted.length, 1);
      assert.match(String(aborted[0]), /write failed/);
      assert.equal(files.has("a"), false);
    });
  }
});

describe("OPFS media backend", () => {
  it("reads, writes and removes files named by encoded media ids", async () => {
    const { directory, files, directoryRequests } = createWritableDirectory();
    const backend = createOpfsMediaBackend(directory);
    assert.equal(backend.kind, "opfs");
    await backend.write("clip/1", new Blob(["bytes"]));
    assert.deepEqual([...files.keys()], ["clip%2F1"]);
    assert.equal(await (await backend.read("clip/1"))?.text(), "bytes");
    await backend.remove("clip/1");
    assert.equal(files.size, 0);
    assert.deepEqual(directoryRequests, ["media"]);
  });

  it("returns null when reading a missing file", async () => {
    const { directory } = createWritableDirectory();
    assert.equal(await createOpfsMediaBackend(directory).read("missing"), null);
  });

  for (const [label, error] of [
    ["an error with another name", new Error("denied")],
    ["a non-object error", "denied"],
    ["a null error", null],
  ] as const) {
    it(`rethrows ${label} from read and remove`, async () => {
      const { directory } = createWritableDirectory({
        async getFileHandle() {
          throw error;
        },
        async removeEntry() {
          throw error;
        },
      });
      const backend = createOpfsMediaBackend(directory);
      await assert.rejects(backend.read("a"), (thrown) => thrown === error);
      await assert.rejects(backend.remove("a"), (thrown) => thrown === error);
    });
  }

  it("ignores removing a missing file", async () => {
    const { directory } = createWritableDirectory();
    await createOpfsMediaBackend(directory).remove("missing");
  });

  it("retries opening the media directory after a failure", async () => {
    const { directory } = createWritableDirectory();
    let attempts = 0;
    const root: OpfsDirectoryHandle = {
      ...directory,
      async getDirectoryHandle(name, options) {
        attempts += 1;
        assert.equal(name, "media");
        assert.deepEqual(options, { create: true });
        if (attempts === 1) {
          throw new Error("busy");
        }
        return directory;
      },
    };
    const backend = createOpfsMediaBackend(root);
    await assert.rejects(backend.read("a"), /busy/);
    assert.equal(await backend.read("a"), null);
    assert.equal(await backend.read("a"), null);
    assert.equal(attempts, 2);
  });
});

describe("OPFS media worker client", () => {
  function createPort() {
    const posted: OpfsMediaWorkerRequest[] = [];
    const port: OpfsMediaWorkerPort = {
      onmessage: null,
      onerror: null,
      postMessage(request) {
        posted.push(request);
      },
      terminate() {},
    };
    const reply = (response: OpfsMediaWorkerResponse) =>
      port.onmessage?.({ data: response } as MessageEvent);
    return { port, posted, reply };
  }

  it("ignores responses to unknown requests", async () => {
    const { port, posted, reply } = createPort();
    const client = createOpfsMediaWorkerClient(port);
    const probe = client.probe();
    reply({ id: 99, ok: true, supported: false });
    assert.equal(posted.length, 1);
    reply({ id: posted[0].id, ok: true, supported: true });
    assert.equal(await probe, true);
    // A late duplicate reply for a settled request is ignored too.
    reply({ id: posted[0].id, ok: true, supported: false });
  });

  it("sends writes to the media directory", async () => {
    const { port, posted, reply } = createPort();
    const client = createOpfsMediaWorkerClient(port);
    const blob = new Blob(["abc"]);
    const write = client.write("a", blob);
    assert.deepEqual(posted, [
      { type: "write", directory: "media", name: "a", blob, id: 1 },
    ]);
    reply({ id: 1, ok: true });
    await write;
  });

  it("fails every pending request when the worker errors", async () => {
    const { port, posted, reply } = createPort();
    const client = createOpfsMediaWorkerClient(port);
    const first = client.write("a", new Blob(["a"]));
    const second = client.probe();
    port.onerror?.(new Event("error"));
    await assert.rejects(first, /OPFS media worker failed/);
    await assert.rejects(second, /OPFS media worker failed/);
    // Replies after the failure no longer reach the settled requests.
    reply({ id: posted[0].id, ok: true });
  });
});

type GlobalOverrides = {
  navigator?: unknown;
  FileSystemFileHandle?: unknown;
  Worker?: unknown;
};

// Replaces browser globals for one test and restores them afterwards. A key
// set to undefined removes the global.
async function withGlobals<T>(
  overrides: GlobalOverrides,
  run: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    if (value === undefined) {
      delete (globalThis as Record<string, unknown>)[key];
    } else {
      Object.defineProperty(globalThis, key, {
        value,
        configurable: true,
        writable: true,
      });
    }
  }
  try {
    return await run();
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
  }
}

function storageNavigator(getDirectory: () => Promise<OpfsDirectoryHandle>) {
  return { storage: { getDirectory } };
}

class WritableFileHandle {
  createWritable() {}
}

class ReadOnlyFileHandle {}

// A stand-in for the browser Worker that answers probes and records writes.
function fakeWorkerClass(
  options: { supported?: boolean; throwOnCreate?: boolean } = {},
) {
  const instances: FakeWorker[] = [];
  class FakeWorker {
    url: URL;
    options: unknown;
    terminated = false;
    writes: string[] = [];
    onmessage: ((event: { data: OpfsMediaWorkerResponse }) => void) | null =
      null;
    onerror: ((event: unknown) => void) | null = null;
    constructor(url: URL, workerOptions: unknown) {
      if (options.throwOnCreate) {
        throw new Error("workers blocked");
      }
      this.url = url;
      this.options = workerOptions;
      instances.push(this);
    }
    postMessage(request: OpfsMediaWorkerRequest) {
      if (request.type === "write") {
        this.writes.push(request.name);
      }
      const response: OpfsMediaWorkerResponse =
        request.type === "probe"
          ? { id: request.id, ok: true, supported: options.supported ?? true }
          : { id: request.id, ok: true };
      queueMicrotask(() => this.onmessage?.({ data: response }));
    }
    terminate() {
      this.terminated = true;
    }
  }
  return { FakeWorker, instances };
}

describe("opening the OPFS media backend", () => {
  it("falls back without a navigator", async () => {
    await withGlobals({ navigator: undefined }, async () => {
      assert.equal(await openOpfsMediaBackend(), null);
    });
  });

  it("falls back without navigator.storage.getDirectory", async () => {
    await withGlobals({ navigator: {} }, async () => {
      assert.equal(await openOpfsMediaBackend(), null);
    });
  });

  it("writes from the main thread when createWritable exists", async () => {
    const { directory, files } = createWritableDirectory();
    const { FakeWorker, instances } = fakeWorkerClass();
    await withGlobals(
      {
        navigator: storageNavigator(async () => directory),
        FileSystemFileHandle: WritableFileHandle,
        Worker: FakeWorker,
      },
      async () => {
        const backend = await openOpfsMediaBackend();
        assert.equal(backend?.kind, "opfs");
        await backend?.write("a", new Blob(["main thread"]));
        assert.equal(new TextDecoder().decode(files.get("a")), "main thread");
        assert.equal(instances.length, 0);
      },
    );
  });

  it("writes through the sync access handle worker without createWritable", async () => {
    const { directory, files } = createWritableDirectory();
    const { FakeWorker, instances } = fakeWorkerClass();
    await withGlobals(
      {
        navigator: storageNavigator(async () => directory),
        FileSystemFileHandle: ReadOnlyFileHandle,
        Worker: FakeWorker,
      },
      async () => {
        const backend = await openOpfsMediaBackend();
        assert.equal(instances.length, 1);
        const [worker] = instances;
        assert.match(worker.url.pathname, /opfs-media\.worker\.ts$/);
        assert.deepEqual(worker.options, { type: "module" });
        await backend?.write("clip/1", new Blob(["worker"]));
        assert.deepEqual(worker.writes, ["clip%2F1"]);
        assert.equal(files.size, 0);
        assert.equal(worker.terminated, false);
      },
    );
  });

  it("stops the worker and falls back when it lacks sync access handles", async () => {
    const { directory } = createWritableDirectory();
    const { FakeWorker, instances } = fakeWorkerClass({ supported: false });
    await withGlobals(
      {
        navigator: storageNavigator(async () => directory),
        FileSystemFileHandle: undefined,
        Worker: FakeWorker,
      },
      async () => {
        assert.equal(await openOpfsMediaBackend(), null);
        assert.equal(instances.length, 1);
        assert.equal(instances[0].terminated, true);
      },
    );
  });

  for (const [label, Worker] of [
    ["without Worker", undefined],
    [
      "when the worker cannot start",
      fakeWorkerClass({ throwOnCreate: true }).FakeWorker,
    ],
  ] as const) {
    it(`falls back ${label}`, async () => {
      const { directory } = createWritableDirectory();
      await withGlobals(
        {
          navigator: storageNavigator(async () => directory),
          FileSystemFileHandle: undefined,
          Worker,
        },
        async () => {
          assert.equal(await openOpfsMediaBackend(), null);
        },
      );
    });
  }

  it("falls back when the OPFS root cannot be opened", async () => {
    await withGlobals(
      {
        navigator: storageNavigator(async () => {
          throw new Error("security");
        }),
        FileSystemFileHandle: WritableFileHandle,
      },
      async () => {
        assert.equal(await openOpfsMediaBackend(), null);
      },
    );
  });

  it("stops the sync worker when the OPFS root cannot be opened", async () => {
    const { FakeWorker, instances } = fakeWorkerClass();
    await withGlobals(
      {
        navigator: storageNavigator(async () => {
          throw new Error("security");
        }),
        FileSystemFileHandle: undefined,
        Worker: FakeWorker,
      },
      async () => {
        assert.equal(await openOpfsMediaBackend(), null);
        assert.equal(instances.length, 1);
        assert.equal(instances[0].terminated, true);
      },
    );
  });
});
