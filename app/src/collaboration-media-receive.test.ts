import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type {
  ControlMessage,
  IncomingTransfer,
  MediaContext,
  MediaPeer,
} from "./collaboration-media-types.ts";

// The media modules import their siblings without an extension, as Vite
// allows.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { handleControlMessage, handleDataMessage } = await import(
  "./collaboration-media-receive.ts"
);
const { HEADER_SIZE, TRANSFER_STALL_TIMEOUT_MS } = await import(
  "./collaboration-media-types.ts"
);

type Fixture = {
  ctx: MediaContext;
  peer: MediaPeer;
  sent: Array<string | ArrayBuffer>;
  changes: number;
};

function fixture(resolveMedia?: (id: string) => Promise<Blob | null>): Fixture {
  const sent: Array<string | ArrayBuffer> = [];
  const state = { changes: 0 } as Fixture;
  const channel = {
    readyState: "open",
    bufferedAmount: 0,
    send(data: string | ArrayBuffer) {
      sent.push(data);
    },
  } as unknown as RTCDataChannel;
  const peer: MediaPeer = {
    peerId: "peer-1",
    peer: {
      connected: true,
      destroyed: false,
      _pc: null,
      on() {},
      removeListener() {},
    },
    channel,
    ready: false,
    closed: false,
    readyWaiters: new Set(),
    incoming: new Map(),
    outgoing: new Map(),
    queue: [],
    activeOutgoing: 0,
    onConnect() {},
    onClose() {},
  };
  const ctx: MediaContext = {
    options: {
      provider: {} as MediaContext["options"]["provider"],
      resolveMedia,
      onChange() {
        state.changes += 1;
      },
    },
    log() {},
    peers: new Map([[peer.peerId, peer]]),
    nextReq: 1,
    destroyed: false,
  };
  state.ctx = ctx;
  state.peer = peer;
  state.sent = sent;
  return state;
}

function controls(sent: Array<string | ArrayBuffer>) {
  return sent
    .filter((data): data is string => typeof data === "string")
    .map((data) => JSON.parse(data) as ControlMessage);
}

type Settled = { blob?: Blob | null; error?: unknown; progress: number[][] };

function incoming(peer: MediaPeer, req: number) {
  const settled: Settled = { progress: [] };
  const transfer: IncomingTransfer = {
    resolve(blob) {
      settled.blob = blob;
    },
    reject(error) {
      settled.error = error;
    },
    onProgress(received, total) {
      settled.progress.push([received, total]);
    },
    chunks: [],
    received: 0,
    size: 0,
    type: "",
    hasMeta: false,
    stallTimer: 0,
  };
  peer.incoming.set(req, transfer);
  return { transfer, settled };
}

function frame(req: number, bytes: number[]) {
  const data = new Uint8Array(HEADER_SIZE + bytes.length);
  new DataView(data.buffer).setUint32(0, req);
  data.set(bytes, HEADER_SIZE);
  return data.buffer;
}

function flush() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

const originalWindow = globalThis.window;

beforeEach(() => {
  (globalThis as { window?: unknown }).window = globalThis;
  mock.timers.enable({ apis: ["setTimeout"] });
});

afterEach(() => {
  mock.timers.reset();
  (globalThis as { window?: unknown }).window = originalWindow;
});

describe("handleControlMessage hello", () => {
  it("acks a peer's hello and marks the peer ready", () => {
    const f = fixture();
    handleControlMessage(f.ctx, f.peer, { t: "hello" });
    assert.deepEqual(controls(f.sent), [{ t: "hello", ack: true }]);
    assert.equal(f.peer.ready, true);
    assert.equal(f.changes, 1);
  });

  it("does not ack an ack, so the handshake ends", () => {
    const f = fixture();
    handleControlMessage(f.ctx, f.peer, { t: "hello", ack: true });
    assert.deepEqual(f.sent, []);
    assert.equal(f.peer.ready, true);
  });
});

describe("handleControlMessage want", () => {
  it("serves a requested media id, reporting a miss when it is absent", async () => {
    const asked: string[] = [];
    const f = fixture(async (id) => {
      asked.push(id);
      return null;
    });
    handleControlMessage(f.ctx, f.peer, { t: "want", req: 7, id: "clip" });
    assert.equal(f.peer.outgoing.has(7), true);
    await flush();
    assert.deepEqual(asked, ["clip"]);
    assert.deepEqual(controls(f.sent), [{ t: "miss", req: 7 }]);
    assert.equal(f.peer.outgoing.has(7), false);
  });

  it("ignores malformed or duplicate requests", async () => {
    const asked: string[] = [];
    const f = fixture(async (id) => {
      asked.push(id);
      return null;
    });
    const existing = { req: 3, id: "old", canceled: false };
    f.peer.outgoing.set(3, existing);
    handleControlMessage(f.ctx, f.peer, { t: "want", req: 3, id: "dup" });
    handleControlMessage(f.ctx, f.peer, {
      t: "want",
      req: "4",
      id: "x",
    } as unknown as ControlMessage);
    handleControlMessage(f.ctx, f.peer, {
      t: "want",
      req: 5,
      id: 9,
    } as unknown as ControlMessage);
    await flush();
    assert.deepEqual(asked, []);
    assert.equal(f.peer.outgoing.get(3), existing);
    assert.deepEqual([...f.peer.outgoing.keys()], [3]);
    assert.deepEqual(f.sent, []);
  });
});

describe("handleControlMessage cancel", () => {
  it("cancels a queued outgoing transfer and drops it from the queue", () => {
    const f = fixture();
    const first = { req: 1, id: "a", canceled: false };
    const second = { req: 2, id: "b", canceled: false };
    f.peer.outgoing.set(1, first);
    f.peer.outgoing.set(2, second);
    f.peer.queue.push(first, second);
    handleControlMessage(f.ctx, f.peer, { t: "cancel", req: 2 });
    assert.equal(second.canceled, true);
    assert.equal(first.canceled, false);
    assert.deepEqual(f.peer.queue, [first]);
    assert.deepEqual([...f.peer.outgoing.keys()], [1]);
  });

  it("cancels an active transfer that is no longer queued", () => {
    const f = fixture();
    const active = { req: 1, id: "a", canceled: false };
    f.peer.outgoing.set(1, active);
    handleControlMessage(f.ctx, f.peer, { t: "cancel", req: 1 });
    assert.equal(active.canceled, true);
    assert.equal(f.peer.outgoing.size, 0);
    assert.deepEqual(f.peer.queue, []);
  });

  it("ignores a cancel for an unknown request", () => {
    const f = fixture();
    handleControlMessage(f.ctx, f.peer, { t: "cancel", req: 9 });
    assert.equal(f.peer.outgoing.size, 0);
  });
});

describe("handleControlMessage meta", () => {
  it("records size and type, reports zero progress, and arms the stall timer", () => {
    const f = fixture();
    const { transfer, settled } = incoming(f.peer, 4);
    handleControlMessage(f.ctx, f.peer, {
      t: "meta",
      req: 4,
      size: 10,
      type: "video/mp4",
    });
    assert.equal(transfer.hasMeta, true);
    assert.equal(transfer.size, 10);
    assert.equal(transfer.type, "video/mp4");
    assert.deepEqual(settled.progress, [[0, 10]]);

    mock.timers.tick(TRANSFER_STALL_TIMEOUT_MS);
    assert.equal((settled.error as Error).message, "Media transfer stalled.");
    assert.equal(f.peer.incoming.has(4), false);
    assert.deepEqual(controls(f.sent), [{ t: "cancel", req: 4 }]);
  });

  it("falls back to an empty type when the peer sends none", () => {
    const f = fixture();
    const { transfer } = incoming(f.peer, 4);
    handleControlMessage(f.ctx, f.peer, {
      t: "meta",
      req: 4,
      size: 0,
      type: 5,
    } as unknown as ControlMessage);
    assert.equal(transfer.type, "");
    assert.equal(transfer.hasMeta, true);
  });

  for (const size of [-1, 1.5, "10", Number.MAX_SAFE_INTEGER + 1]) {
    it(`cancels the transfer on invalid size ${String(size)}`, () => {
      const f = fixture();
      const { transfer, settled } = incoming(f.peer, 4);
      handleControlMessage(f.ctx, f.peer, {
        t: "meta",
        req: 4,
        size,
        type: "",
      } as unknown as ControlMessage);
      assert.equal((settled.error as Error).message, "Invalid media metadata.");
      assert.equal(transfer.hasMeta, false);
      assert.equal(f.peer.incoming.has(4), false);
      assert.deepEqual(controls(f.sent), [{ t: "cancel", req: 4 }]);
    });
  }

  it("ignores meta for an unknown request", () => {
    const f = fixture();
    handleControlMessage(f.ctx, f.peer, {
      t: "meta",
      req: 4,
      size: 1,
      type: "",
    });
    assert.deepEqual(f.sent, []);
  });
});

describe("handleControlMessage miss, end, err", () => {
  it("resolves a miss as null", () => {
    const f = fixture();
    const { settled } = incoming(f.peer, 2);
    handleControlMessage(f.ctx, f.peer, { t: "miss", req: 2 });
    assert.equal(settled.blob, null);
    assert.equal(f.peer.incoming.has(2), false);
  });

  it("resolves the assembled blob when all announced bytes arrived", async () => {
    const f = fixture();
    const { settled } = incoming(f.peer, 2);
    handleControlMessage(f.ctx, f.peer, {
      t: "meta",
      req: 2,
      size: 3,
      type: "audio/wav",
    });
    handleDataMessage(f.peer, frame(2, [1, 2]));
    handleDataMessage(f.peer, frame(2, [3]));
    handleControlMessage(f.ctx, f.peer, { t: "end", req: 2 });
    const blob = settled.blob as Blob;
    assert.equal(blob.type, "audio/wav");
    assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [1, 2, 3]);
    assert.deepEqual(settled.progress, [
      [0, 3],
      [2, 3],
      [3, 3],
    ]);
    assert.equal(f.peer.incoming.has(2), false);
    // Finishing cleared the stall timer, so it never fires a cancel.
    mock.timers.tick(TRANSFER_STALL_TIMEOUT_MS);
    assert.deepEqual(f.sent, []);
  });

  it("rejects an end that arrives short of the announced size", () => {
    const f = fixture();
    const { settled } = incoming(f.peer, 2);
    handleControlMessage(f.ctx, f.peer, {
      t: "meta",
      req: 2,
      size: 3,
      type: "",
    });
    handleDataMessage(f.peer, frame(2, [1]));
    handleControlMessage(f.ctx, f.peer, { t: "end", req: 2 });
    assert.equal(
      (settled.error as Error).message,
      "Media transfer size mismatch: received 1 of 3 bytes.",
    );
  });

  it("rejects an end that arrives before any metadata", () => {
    const f = fixture();
    const { settled } = incoming(f.peer, 2);
    handleControlMessage(f.ctx, f.peer, { t: "end", req: 2 });
    assert.equal(
      (settled.error as Error).message,
      "Media transfer size mismatch: received 0 of 0 bytes.",
    );
  });

  it("rejects with the peer's error message, or a default one", () => {
    const f = fixture();
    const a = incoming(f.peer, 1);
    const b = incoming(f.peer, 2);
    const c = incoming(f.peer, 3);
    handleControlMessage(f.ctx, f.peer, {
      t: "err",
      req: 1,
      message: "disk gone",
    });
    handleControlMessage(f.ctx, f.peer, { t: "err", req: 2, message: "" });
    handleControlMessage(f.ctx, f.peer, {
      t: "err",
      req: 3,
    } as unknown as ControlMessage);
    assert.equal((a.settled.error as Error).message, "disk gone");
    assert.equal(
      (b.settled.error as Error).message,
      "Peer failed to send media.",
    );
    assert.equal(
      (c.settled.error as Error).message,
      "Peer failed to send media.",
    );
    assert.equal(f.peer.incoming.size, 0);
  });

  it("ignores miss, end, and err for unknown requests and unknown types", () => {
    const f = fixture();
    const { settled } = incoming(f.peer, 1);
    handleControlMessage(f.ctx, f.peer, { t: "miss", req: 9 });
    handleControlMessage(f.ctx, f.peer, { t: "end", req: 9 });
    handleControlMessage(f.ctx, f.peer, { t: "err", req: 9, message: "x" });
    handleControlMessage(f.ctx, f.peer, {
      t: "bogus",
    } as unknown as ControlMessage);
    assert.deepEqual(settled, { progress: [] });
    assert.equal(f.peer.incoming.size, 1);
    assert.deepEqual(f.sent, []);
  });
});

describe("handleDataMessage", () => {
  it("ignores frames shorter than the header", () => {
    const f = fixture();
    const { transfer } = incoming(f.peer, 0);
    transfer.hasMeta = true;
    transfer.size = 5;
    handleDataMessage(f.peer, new ArrayBuffer(HEADER_SIZE - 1));
    assert.equal(transfer.received, 0);
  });

  it("ignores frames for unknown requests or before metadata", () => {
    const f = fixture();
    const { transfer, settled } = incoming(f.peer, 1);
    handleDataMessage(f.peer, frame(1, [1, 2]));
    handleDataMessage(f.peer, frame(8, [1, 2]));
    assert.equal(transfer.received, 0);
    assert.deepEqual(transfer.chunks, []);
    assert.deepEqual(settled.progress, []);
  });

  it("re-arms the stall timer on every chunk", () => {
    const f = fixture();
    const { settled } = incoming(f.peer, 1);
    handleControlMessage(f.ctx, f.peer, {
      t: "meta",
      req: 1,
      size: 4,
      type: "",
    });
    mock.timers.tick(TRANSFER_STALL_TIMEOUT_MS - 1);
    handleDataMessage(f.peer, frame(1, [1]));
    mock.timers.tick(TRANSFER_STALL_TIMEOUT_MS - 1);
    assert.equal(settled.error, undefined);
    mock.timers.tick(1);
    assert.equal(
      (settled.error as unknown as Error).message,
      "Media transfer stalled.",
    );
  });

  it("cancels a transfer that exceeds its announced size", () => {
    const f = fixture();
    const { transfer, settled } = incoming(f.peer, 1);
    handleControlMessage(f.ctx, f.peer, {
      t: "meta",
      req: 1,
      size: 2,
      type: "",
    });
    handleDataMessage(f.peer, frame(1, [1, 2, 3]));
    assert.equal(
      (settled.error as Error).message,
      "Media transfer exceeded announced size.",
    );
    assert.equal(transfer.received, 0);
    assert.equal(f.peer.incoming.has(1), false);
    assert.deepEqual(controls(f.sent), [{ t: "cancel", req: 1 }]);
  });
});
