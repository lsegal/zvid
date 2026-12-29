import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import {
  BUFFERED_HIGH_THRESHOLD,
  CHUNK_SIZE,
  HEADER_SIZE,
  type MediaContext,
  type MediaPeer,
  type MediaResolver,
  type OutgoingTransfer,
  READ_SIZE,
} from "./collaboration-media-types.ts";

// The app's sources import sibling modules without an extension, which Vite
// resolves and Node does not.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      try {
        return nextResolve(specifier, context);
      } catch {
        return nextResolve(`${specifier}.ts`, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const { pumpOutgoing } = await import("./collaboration-media-serve.ts");

type Listener = () => void;

// Minimal RTCDataChannel: records sent payloads and lets tests drive
// `bufferedAmount` and the `bufferedamountlow` / `close` events.
class FakeChannel {
  readyState: RTCDataChannelState = "open";
  bufferedAmount = 0;
  sent: (string | ArrayBuffer)[] = [];
  throwOnSend = false;
  failBinary = false;
  onSend?: (data: string | ArrayBuffer) => void;
  listeners = new Map<string, Set<Listener>>();

  send(data: string | ArrayBuffer) {
    if (this.throwOnSend || (this.failBinary && typeof data !== "string")) {
      throw new Error("send failed");
    }
    this.sent.push(data);
    this.onSend?.(data);
  }

  addEventListener(type: string, listener: Listener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string) {
    for (const listener of Array.from(this.listeners.get(type) ?? [])) {
      listener();
    }
  }

  listenerCount() {
    let count = 0;
    for (const set of this.listeners.values()) {
      count += set.size;
    }
    return count;
  }

  controls() {
    return this.sent
      .filter((data): data is string => typeof data === "string")
      .map((data) => JSON.parse(data));
  }

  frames() {
    return this.sent.filter(
      (data): data is ArrayBuffer => typeof data !== "string",
    );
  }
}

function createPeer(channel: FakeChannel | null): MediaPeer {
  return {
    peerId: "peer-1",
    peer: {
      connected: true,
      destroyed: false,
      _pc: null,
      on() {},
      removeListener() {},
    },
    channel: channel as unknown as RTCDataChannel | null,
    ready: true,
    closed: false,
    readyWaiters: new Set(),
    incoming: new Map(),
    outgoing: new Map(),
    queue: [],
    activeOutgoing: 0,
    onConnect() {},
    onClose() {},
  };
}

function createContext(resolveMedia?: MediaResolver) {
  const logs: { event: string; payload?: unknown }[] = [];
  const ctx: MediaContext = {
    options: {
      provider: {} as MediaContext["options"]["provider"],
      resolveMedia,
      onChange() {},
    },
    log(event, payload) {
      logs.push({ event, payload });
    },
    peers: new Map(),
    nextReq: 1,
    destroyed: false,
  };
  return { ctx, logs };
}

function enqueue(mediaPeer: MediaPeer, req: number, id = `media-${req}`) {
  const transfer: OutgoingTransfer = { req, id, canceled: false };
  mediaPeer.queue.push(transfer);
  mediaPeer.outgoing.set(req, transfer);
  return transfer;
}

// Resolves once every queued and active transfer on the peer has settled.
async function settle(mediaPeer: MediaPeer) {
  for (let i = 0; i < 200; i += 1) {
    if (mediaPeer.activeOutgoing === 0 && mediaPeer.queue.length === 0) {
      // Let the final `.finally` handlers run.
      await new Promise((resolve) => setImmediate(resolve));
      if (mediaPeer.activeOutgoing === 0) {
        return;
      }
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("transfers did not settle");
}

function bytes(length: number) {
  const data = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) {
    data[i] = i % 251;
  }
  return data;
}

function decodeFrame(frame: ArrayBuffer) {
  return {
    req: new DataView(frame).getUint32(0),
    payload: new Uint8Array(frame, HEADER_SIZE),
  };
}

describe("pumpOutgoing", () => {
  it("streams a blob as meta, framed chunks, and end", async () => {
    const data = bytes(READ_SIZE + CHUNK_SIZE + 10);
    const blob = new Blob([data], { type: "video/mp4" });
    const requested: string[] = [];
    const { ctx, logs } = createContext(async (id) => {
      requested.push(id);
      return blob;
    });
    const channel = new FakeChannel();
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 7, "clip");

    pumpOutgoing(ctx, mediaPeer);
    await settle(mediaPeer);

    assert.deepEqual(requested, ["clip"]);
    const controls = channel.controls();
    assert.deepEqual(controls, [
      { t: "meta", req: 7, size: data.byteLength, type: "video/mp4" },
      { t: "end", req: 7 },
    ]);
    // Meta is sent before any chunk, and end after all of them.
    assert.equal(typeof channel.sent[0], "string");
    assert.equal(typeof channel.sent.at(-1), "string");

    const frames = channel.frames().map(decodeFrame);
    // READ_SIZE splits into 16 chunks; the remainder into one full and one
    // 10-byte chunk.
    assert.equal(frames.length, READ_SIZE / CHUNK_SIZE + 2);
    for (const frame of frames) {
      assert.equal(frame.req, 7);
      assert.ok(frame.payload.byteLength <= CHUNK_SIZE);
    }
    assert.equal(frames.at(-1)?.payload.byteLength, 10);
    const joined = new Uint8Array(data.byteLength);
    let offset = 0;
    for (const frame of frames) {
      joined.set(frame.payload, offset);
      offset += frame.payload.byteLength;
    }
    assert.deepEqual(joined, data);

    assert.deepEqual(
      logs.map((entry) => entry.event),
      ["collaboration:media:serve:start", "collaboration:media:serve:end"],
    );
    assert.deepEqual(logs[0].payload, {
      peerId: "peer-1",
      mediaId: "clip",
      size: data.byteLength,
    });
    assert.deepEqual(logs[1].payload, { peerId: "peer-1", mediaId: "clip" });
    assert.equal(mediaPeer.outgoing.size, 0);
    assert.equal(mediaPeer.activeOutgoing, 0);
  });

  it("sends meta and end with no chunks for an empty blob", async () => {
    const { ctx } = createContext(async () => new Blob([]));
    const channel = new FakeChannel();
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 1);

    pumpOutgoing(ctx, mediaPeer);
    await settle(mediaPeer);

    assert.deepEqual(channel.controls(), [
      { t: "meta", req: 1, size: 0, type: "" },
      { t: "end", req: 1 },
    ]);
    assert.equal(channel.frames().length, 0);
  });

  it("reports a miss when the media can't be resolved", async () => {
    const { ctx, logs } = createContext(async () => null);
    const channel = new FakeChannel();
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 3, "gone");

    pumpOutgoing(ctx, mediaPeer);
    await settle(mediaPeer);

    assert.deepEqual(channel.controls(), [{ t: "miss", req: 3 }]);
    assert.deepEqual(logs, [
      {
        event: "collaboration:media:serve:miss",
        payload: { peerId: "peer-1", mediaId: "gone" },
      },
    ]);
    assert.equal(mediaPeer.outgoing.size, 0);
  });

  it("reports a miss when no resolver is configured", async () => {
    const { ctx } = createContext();
    const channel = new FakeChannel();
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 4);

    pumpOutgoing(ctx, mediaPeer);
    await settle(mediaPeer);

    assert.deepEqual(channel.controls(), [{ t: "miss", req: 4 }]);
  });

  it("forwards a resolver error to the peer", async () => {
    const { ctx, logs } = createContext(async () => {
      throw new Error("disk unplugged");
    });
    const channel = new FakeChannel();
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 5);

    pumpOutgoing(ctx, mediaPeer);
    await settle(mediaPeer);

    assert.deepEqual(channel.controls(), [
      { t: "err", req: 5, message: "disk unplugged" },
    ]);
    assert.deepEqual(logs, []);
  });

  it("stringifies a non-Error resolver rejection", async () => {
    const { ctx } = createContext(() => Promise.reject("nope"));
    const channel = new FakeChannel();
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 6);

    pumpOutgoing(ctx, mediaPeer);
    await settle(mediaPeer);

    assert.deepEqual(channel.controls(), [
      { t: "err", req: 6, message: "nope" },
    ]);
  });

  it("sends nothing when the transfer is canceled while resolving", async () => {
    let release: (blob: Blob) => void = () => {};
    const { ctx, logs } = createContext(
      () =>
        new Promise<Blob>((resolve) => {
          release = resolve;
        }),
    );
    const channel = new FakeChannel();
    const mediaPeer = createPeer(channel);
    const transfer = enqueue(mediaPeer, 8);

    pumpOutgoing(ctx, mediaPeer);
    await new Promise((resolve) => setImmediate(resolve));
    transfer.canceled = true;
    release(new Blob([bytes(10)]));
    await settle(mediaPeer);

    assert.deepEqual(channel.sent, []);
    assert.deepEqual(logs, []);
    assert.equal(mediaPeer.outgoing.size, 0);
  });

  it("stops after meta when the channel won't send it", async () => {
    const { ctx, logs } = createContext(async () => new Blob([bytes(10)]));
    const channel = new FakeChannel();
    channel.throwOnSend = true;
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 9);

    pumpOutgoing(ctx, mediaPeer);
    await settle(mediaPeer);

    assert.deepEqual(channel.sent, []);
    assert.deepEqual(
      logs.map((entry) => entry.event),
      ["collaboration:media:serve:start"],
    );
    assert.equal(mediaPeer.outgoing.size, 0);
  });

  it("stops without end when a chunk fails to send", async () => {
    const { ctx, logs } = createContext(
      async () => new Blob([bytes(CHUNK_SIZE * 2)]),
    );
    const channel = new FakeChannel();
    channel.failBinary = true;
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 10);

    pumpOutgoing(ctx, mediaPeer);
    await settle(mediaPeer);

    assert.deepEqual(channel.controls(), [
      { t: "meta", req: 10, size: CHUNK_SIZE * 2, type: "" },
    ]);
    assert.equal(channel.frames().length, 0);
    assert.deepEqual(
      logs.map((entry) => entry.event),
      ["collaboration:media:serve:start"],
    );
  });

  it("stops mid-blob when the transfer is canceled between chunks", async () => {
    const { ctx } = createContext(
      async () => new Blob([bytes(CHUNK_SIZE * 3)]),
    );
    const channel = new FakeChannel();
    const mediaPeer = createPeer(channel);
    const transfer = enqueue(mediaPeer, 11);
    channel.onSend = (data) => {
      if (typeof data !== "string") {
        transfer.canceled = true;
      }
    };

    pumpOutgoing(ctx, mediaPeer);
    await settle(mediaPeer);

    assert.equal(channel.frames().length, 1);
    assert.deepEqual(channel.controls(), [
      { t: "meta", req: 11, size: CHUNK_SIZE * 3, type: "" },
    ]);
  });

  it("stops when the peer loses its channel mid-transfer", async () => {
    const { ctx } = createContext(
      async () => new Blob([bytes(CHUNK_SIZE * 3)]),
    );
    const channel = new FakeChannel();
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 12);
    channel.onSend = (data) => {
      if (typeof data !== "string") {
        mediaPeer.channel = null;
      }
    };

    pumpOutgoing(ctx, mediaPeer);
    await settle(mediaPeer);

    assert.equal(channel.frames().length, 1);
    assert.deepEqual(
      channel.controls().map((message) => message.t),
      ["meta"],
    );
  });

  it("waits for the send buffer to drain before the next chunk", async () => {
    const { ctx } = createContext(
      async () => new Blob([bytes(CHUNK_SIZE * 2)]),
    );
    const channel = new FakeChannel();
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 13);
    channel.onSend = (data) => {
      if (typeof data !== "string") {
        channel.bufferedAmount = BUFFERED_HIGH_THRESHOLD + 1;
      }
    };

    pumpOutgoing(ctx, mediaPeer);
    for (let i = 0; i < 50 && channel.listenerCount() === 0; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    // Paused on a full buffer after the first chunk.
    assert.equal(channel.frames().length, 1);
    assert.equal(channel.listenerCount(), 2);
    assert.equal(mediaPeer.activeOutgoing, 1);

    channel.bufferedAmount = 0;
    channel.emit("bufferedamountlow");
    await settle(mediaPeer);

    assert.equal(channel.frames().length, 2);
    assert.equal(channel.listenerCount(), 0);
    assert.deepEqual(
      channel.controls().map((message) => message.t),
      ["meta", "end"],
    );
  });

  it("stops a paused chunk when the transfer is canceled during the wait", async () => {
    const { ctx } = createContext(
      async () => new Blob([bytes(CHUNK_SIZE * 2)]),
    );
    const channel = new FakeChannel();
    channel.bufferedAmount = BUFFERED_HIGH_THRESHOLD + 1;
    const mediaPeer = createPeer(channel);
    const transfer = enqueue(mediaPeer, 14);

    pumpOutgoing(ctx, mediaPeer);
    for (let i = 0; i < 50 && channel.listenerCount() === 0; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(channel.listenerCount(), 2);

    transfer.canceled = true;
    channel.emit("close");
    await settle(mediaPeer);

    assert.equal(channel.frames().length, 0);
    assert.equal(channel.listenerCount(), 0);
    assert.deepEqual(
      channel.controls().map((message) => message.t),
      ["meta"],
    );
  });

  it("doesn't wait on a full buffer once the channel is closing", async () => {
    const { ctx } = createContext(async () => new Blob([bytes(10)]));
    const channel = new FakeChannel();
    channel.bufferedAmount = BUFFERED_HIGH_THRESHOLD + 1;
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 15);
    channel.onSend = () => {
      // The channel starts closing right after meta goes out.
      channel.readyState = "closing";
    };

    pumpOutgoing(ctx, mediaPeer);
    await settle(mediaPeer);

    assert.equal(channel.listenerCount(), 0);
    // Only meta made it; the chunk send fails on the closing channel.
    assert.deepEqual(
      channel.controls().map((message) => message.t),
      ["meta"],
    );
    assert.equal(channel.frames().length, 0);
  });

  it("reports an unexpected failure as a send error", async () => {
    const { ctx } = createContext(async () => {
      const blob = new Blob([bytes(10)]);
      blob.slice = () => {
        throw new Error("read failed");
      };
      return blob;
    });
    const channel = new FakeChannel();
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 16);

    pumpOutgoing(ctx, mediaPeer);
    await settle(mediaPeer);

    assert.deepEqual(channel.controls(), [
      { t: "meta", req: 16, size: 10, type: "" },
      { t: "err", req: 16, message: "Failed to send media." },
    ]);
    assert.equal(mediaPeer.outgoing.size, 0);
    assert.equal(mediaPeer.activeOutgoing, 0);
  });

  it("serves at most two transfers at once and starts the next as one ends", async () => {
    const releases = new Map<string, (blob: Blob | null) => void>();
    const { ctx } = createContext(
      (id) =>
        new Promise<Blob | null>((resolve) => {
          releases.set(id, resolve);
        }),
    );
    const channel = new FakeChannel();
    const mediaPeer = createPeer(channel);
    enqueue(mediaPeer, 1, "a");
    enqueue(mediaPeer, 2, "b");
    enqueue(mediaPeer, 3, "c");

    pumpOutgoing(ctx, mediaPeer);
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(mediaPeer.activeOutgoing, 2);
    assert.deepEqual(Array.from(releases.keys()), ["a", "b"]);
    assert.deepEqual(
      mediaPeer.queue.map((transfer) => transfer.id),
      ["c"],
    );

    releases.get("a")?.(null);
    for (let i = 0; i < 50 && !releases.has("c"); i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(releases.has("c"));
    assert.equal(mediaPeer.activeOutgoing, 2);
    assert.deepEqual(Array.from(mediaPeer.outgoing.keys()), [2, 3]);

    releases.get("b")?.(null);
    releases.get("c")?.(null);
    await settle(mediaPeer);

    assert.deepEqual(channel.controls(), [
      { t: "miss", req: 1 },
      { t: "miss", req: 2 },
      { t: "miss", req: 3 },
    ]);
    assert.equal(mediaPeer.outgoing.size, 0);
  });

  it("starts nothing for a closed peer", () => {
    let resolved = 0;
    const { ctx } = createContext(async () => {
      resolved += 1;
      return null;
    });
    const mediaPeer = createPeer(new FakeChannel());
    mediaPeer.closed = true;
    enqueue(mediaPeer, 1);

    pumpOutgoing(ctx, mediaPeer);

    assert.equal(resolved, 0);
    assert.equal(mediaPeer.activeOutgoing, 0);
    assert.equal(mediaPeer.queue.length, 1);
  });
});
