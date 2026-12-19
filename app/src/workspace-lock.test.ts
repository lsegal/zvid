import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createWorkspaceLock } from "./workspace-lock.ts";

// A single-lock stand-in for navigator.locks with `ifAvailable` and `steal`.
function createFakeLocks() {
  let held: { abort: (error: Error) => void } | null = null;

  return {
    request(
      _name: string,
      options: { ifAvailable?: boolean; steal?: boolean },
      callback: (lock: unknown) => Promise<unknown> | unknown,
    ) {
      if (held && options.ifAvailable) {
        return Promise.resolve(callback(null));
      }
      if (held && options.steal) {
        const previous = held;
        held = null;
        previous.abort(new DOMException("Lock stolen", "AbortError"));
      }
      return new Promise<unknown>((resolve, reject) => {
        const entry = { abort: reject };
        held = entry;
        Promise.resolve(callback({ name: "lock" })).then((value) => {
          if (held === entry) {
            held = null;
          }
          resolve(value);
        }, reject);
      });
    },
  };
}

// An in-memory BroadcastChannel bus: each message reaches every other channel
// with the same name, like a real BroadcastChannel does across tabs.
function createFakeChannels() {
  const channels = new Set<{
    name: string;
    onmessage: ((event: { data: unknown }) => void) | null;
  }>();
  const sent: unknown[] = [];
  let closed = 0;

  const create = (name: string) => {
    const channel = {
      name,
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage(message: unknown) {
        sent.push(message);
        for (const other of channels) {
          if (other !== channel && other.name === name) {
            queueMicrotask(() => other.onmessage?.({ data: message }));
          }
        }
      },
      close() {
        closed += 1;
        channels.delete(channel);
      },
    };
    channels.add(channel);
    return channel;
  };

  return {
    create,
    sent,
    closedCount: () => closed,
    deliver(data: unknown) {
      for (const channel of channels) {
        channel.onmessage?.({ data });
      }
    },
  };
}

// Replaces a global for the length of `run`, restoring the original after.
async function withGlobal(
  key: string,
  value: unknown,
  run: () => Promise<void>,
) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
  });
  try {
    await run();
  } finally {
    if (original) {
      Object.defineProperty(globalThis, key, original);
    } else {
      delete (globalThis as Record<string, unknown>)[key];
    }
  }
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

describe("workspace lock", () => {
  it("lets the first tab own the session and turns the second away", async () => {
    const locks = createFakeLocks();
    const name = `test-${Math.random()}`;
    const first = createWorkspaceLock({ locks, name });
    const second = createWorkspaceLock({ locks, name, acquireWaitMs: 0 });

    assert.equal(await first.acquire(), true);
    assert.equal(await second.acquire(), false);
    assert.equal(first.isOwner(), true);
    assert.equal(second.isOwner(), false);

    first.dispose();
    second.dispose();
  });

  it("hands the session over after the owner saves its changes", async () => {
    const locks = createFakeLocks();
    const name = `test-${Math.random()}`;
    const events: string[] = [];
    const first = createWorkspaceLock({
      locks,
      name,
      onFlushRequest: async () => {
        events.push("flushed");
      },
      onLost: () => events.push("lost"),
    });
    const second = createWorkspaceLock({ locks, name });
    await first.acquire();

    await second.takeOver();
    await tick();

    assert.deepEqual(events, ["flushed", "lost"]);
    assert.equal(first.isOwner(), false);
    assert.equal(second.isOwner(), true);

    first.dispose();
    second.dispose();
  });

  it("takes over anyway when the owner does not answer", async () => {
    const locks = createFakeLocks();
    const name = `test-${Math.random()}`;
    const first = createWorkspaceLock({
      locks,
      name,
      createChannel: null,
    });
    const second = createWorkspaceLock({ locks, name, flushTimeoutMs: 10 });
    await first.acquire();

    await second.takeOver();
    await tick();

    assert.equal(first.isOwner(), false);
    assert.equal(second.isOwner(), true);

    first.dispose();
    second.dispose();
  });

  it("waits briefly for a refreshed page's predecessor to let go", async () => {
    const locks = createFakeLocks();
    const name = `test-${Math.random()}`;
    const previous = createWorkspaceLock({ locks, name });
    const next = createWorkspaceLock({ locks, name, acquireWaitMs: 1000 });
    await previous.acquire();
    setTimeout(() => previous.dispose(), 150);

    assert.equal(await next.acquire(), true);
    next.dispose();
  });

  it("releases the lock on dispose so another tab can own it", async () => {
    const locks = createFakeLocks();
    const name = `test-${Math.random()}`;
    const first = createWorkspaceLock({ locks, name });
    const second = createWorkspaceLock({ locks, name });
    await first.acquire();
    first.dispose();
    await tick();

    assert.equal(await second.acquire(), true);
    second.dispose();
  });

  it("always owns the session when tabs cannot be coordinated", async () => {
    const lock = createWorkspaceLock({ locks: null, createChannel: null });

    assert.equal(await lock.acquire(), true);
    assert.equal(lock.isOwner(), true);
    lock.dispose();
  });

  it("uses navigator.locks when no lock manager is passed", async () => {
    const locks = createFakeLocks();
    const name = `test-${Math.random()}`;
    await withGlobal("navigator", { locks }, async () => {
      const first = createWorkspaceLock({ name, createChannel: null });
      const second = createWorkspaceLock({
        name,
        createChannel: null,
        acquireWaitMs: 0,
      });

      assert.equal(await first.acquire(), true);
      // Both tabs share navigator.locks, so the second finds it taken.
      assert.equal(await second.acquire(), false);

      first.dispose();
      second.dispose();
    });
  });

  it("owns the session when the browser has no navigator.locks", async () => {
    await withGlobal("navigator", {}, async () => {
      const lock = createWorkspaceLock({ createChannel: null });

      assert.equal(await lock.acquire(), true);
      assert.equal(lock.isOwner(), true);
      lock.dispose();
    });
  });

  it("skips the flush request when BroadcastChannel is missing", async () => {
    const locks = createFakeLocks();
    const name = `test-${Math.random()}`;
    await withGlobal("BroadcastChannel", undefined, async () => {
      let flushed = false;
      const first = createWorkspaceLock({
        locks,
        name,
        onFlushRequest: async () => {
          flushed = true;
        },
      });
      // A long flush timeout would hang the test if a request were sent.
      const second = createWorkspaceLock({
        locks,
        name,
        flushTimeoutMs: 60_000,
      });
      await first.acquire();

      await second.takeOver();
      await tick();

      assert.equal(flushed, false);
      assert.equal(first.isOwner(), false);
      assert.equal(second.isOwner(), true);

      first.dispose();
      second.dispose();
    });
  });

  it("ignores channel messages that are not lock messages", async () => {
    const channels = createFakeChannels();
    let flushes = 0;
    const lock = createWorkspaceLock({
      locks: null,
      createChannel: channels.create,
      onFlushRequest: async () => {
        flushes += 1;
      },
    });
    await lock.acquire();

    channels.deliver(null);
    channels.deliver("flush-request");
    channels.deliver(42);
    await tick();

    assert.equal(flushes, 0);
    assert.deepEqual(channels.sent, []);
    assert.equal(lock.isOwner(), true);
    lock.dispose();
  });

  it("does not answer flush requests while it does not own the session", async () => {
    const channels = createFakeChannels();
    let flushes = 0;
    const lock = createWorkspaceLock({
      locks: createFakeLocks(),
      createChannel: channels.create,
      onFlushRequest: async () => {
        flushes += 1;
      },
    });

    channels.deliver({ type: "flush-request", id: "x" });
    await tick();

    assert.equal(flushes, 0);
    assert.deepEqual(channels.sent, []);
    lock.dispose();
  });

  it("still answers a flush request when saving fails", async () => {
    const channels = createFakeChannels();
    const owner = createWorkspaceLock({
      locks: null,
      createChannel: channels.create,
      onFlushRequest: async () => {
        throw new Error("disk full");
      },
    });
    await owner.acquire();

    channels.deliver({ type: "flush-request", id: "abc" });
    await tick();

    assert.deepEqual(channels.sent, [{ type: "flushed", id: "abc" }]);
    owner.dispose();
  });

  it("does nothing on takeOver when it already owns the session", async () => {
    const channels = createFakeChannels();
    const lock = createWorkspaceLock({
      locks: createFakeLocks(),
      createChannel: channels.create,
    });
    await lock.acquire();

    await lock.takeOver();

    // No flush request goes out and ownership is unchanged.
    assert.deepEqual(channels.sent, []);
    assert.equal(lock.isOwner(), true);
    lock.dispose();
  });

  it("settles a pending takeOver when it is disposed", async () => {
    const channels = createFakeChannels();
    const locks = createFakeLocks();
    const name = `test-${Math.random()}`;
    // The owner never answers, and the flush timeout is far away.
    const owner = createWorkspaceLock({ locks, name, createChannel: null });
    const taker = createWorkspaceLock({
      locks,
      name,
      createChannel: channels.create,
      flushTimeoutMs: 60_000,
    });
    await owner.acquire();

    const takeOver = taker.takeOver();
    await tick();
    assert.equal(channels.sent.length, 1);
    taker.dispose();
    await takeOver;

    assert.equal(channels.closedCount(), 1);
    owner.dispose();
    taker.dispose();
  });
});
