import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { IDBFactory } from "fake-indexeddb";
import {
  createIdbConnection,
  isClosedConnectionError,
  openIdbDatabase,
} from "./idb-connection.ts";

function setup() {
  const factory = new IDBFactory();
  const opened: IDBDatabase[] = [];
  const connection = createIdbConnection(() =>
    openIdbDatabase(factory, "test-db", 1, (database) => {
      database.createObjectStore("items", { keyPath: "id" });
    }).then((database) => {
      opened.push(database);
      return database;
    }),
  );
  const put = (id: string) =>
    connection.run(
      (database) =>
        new Promise<void>((resolve, reject) => {
          const transaction = database.transaction("items", "readwrite");
          transaction.objectStore("items").put({ id });
          transaction.oncomplete = () => resolve();
          transaction.onabort = () => reject(transaction.error);
        }),
    );
  const count = () =>
    connection.run(
      (database) =>
        new Promise<number>((resolve, reject) => {
          const request = database
            .transaction("items", "readonly")
            .objectStore("items")
            .count();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        }),
    );
  return { factory, opened, connection, put, count };
}

describe("createIdbConnection", () => {
  it("reuses one connection across operations", async () => {
    const { opened, put, count } = setup();
    await put("a");
    await put("b");
    assert.equal(await count(), 2);
    assert.equal(opened.length, 1);
  });

  it("reopens and retries when the connection was closed under it", async () => {
    const { opened, put, count } = setup();
    await put("a");
    // What the browser leaves behind when it closes a connection: every
    // transaction() throws "The database connection is closing".
    opened[0].close();
    await put("b");
    assert.equal(opened.length, 2);
    assert.equal(await count(), 2);
  });

  it("closes its connection for another tab's upgrade or delete", async () => {
    const { factory, opened, put, count } = setup();
    await put("a");
    await new Promise<void>((resolve, reject) => {
      const request = factory.deleteDatabase("test-db");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("delete was blocked"));
    });
    await put("b");
    assert.equal(opened.length, 2);
    assert.equal(await count(), 1);
  });

  it("does not retry other failures", async () => {
    const { connection } = setup();
    let calls = 0;
    await assert.rejects(
      connection.run(async () => {
        calls += 1;
        throw new Error("boom");
      }),
      /boom/,
    );
    assert.equal(calls, 1);
  });

  it("opens again after a failed open", async () => {
    let attempts = 0;
    const factory = new IDBFactory();
    const connection = createIdbConnection(() => {
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error("open failed"))
        : openIdbDatabase(factory, "retry-db", 1, () => {});
    });
    await assert.rejects(
      connection.run(async () => 1),
      /open failed/,
    );
    assert.equal(await connection.run(async () => 2), 2);
  });

  it("rejects when IndexedDB is unavailable", async () => {
    await assert.rejects(
      openIdbDatabase(undefined, "none", 1, () => {}),
      /IndexedDB is unavailable/,
    );
  });
});

describe("isClosedConnectionError", () => {
  it("matches InvalidStateError only", () => {
    assert.equal(isClosedConnectionError({ name: "InvalidStateError" }), true);
    assert.equal(isClosedConnectionError(new Error("x")), false);
    assert.equal(isClosedConnectionError(null), false);
  });
});
