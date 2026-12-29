// Guardrail for #2361 and #2364: one socket must not be able to subscribe
// to a large slice of the room space and receive the announces of rooms it
// was never invited to. Drives the real SignalBroker with fake sockets.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

// The most topics any one socket may end up receiving. y-webrtc subscribes
// to one topic per open room, so a real client needs only a few; the broker's
// own cap may be lower.
const CEILING = 64;
// Far more topics than any cap, as a room-space sweep would send.
const SWEEP = 1000;

class FakeRequestResponsePair {
  request: string;
  response: string;
  constructor(request: string, response: string) {
    this.request = request;
    this.response = response;
  }
}
(globalThis as Record<string, unknown>).WebSocketRequestResponsePair =
  FakeRequestResponsePair;

const { SignalBroker } = await import("../src/index.ts");

class FakeSocket {
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  attachment: unknown = null;
  send(message: string) {
    if (!this.closed) {
      this.sent.push(message);
    }
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
  }
  serializeAttachment(value: unknown) {
    this.attachment = value;
  }
  deserializeAttachment() {
    return this.attachment;
  }
}

function createBroker() {
  const state = {
    setWebSocketAutoResponse() {},
    getWebSockets: () => [],
    acceptWebSocket() {},
  };
  return new SignalBroker(state as unknown as DurableObjectState);
}

function send(
  broker: InstanceType<typeof SignalBroker>,
  ws: FakeSocket,
  message: unknown,
) {
  broker.webSocketMessage(
    ws as unknown as WebSocket,
    JSON.stringify(message),
  );
}

const topic = (index: number) => `room-${index.toString(16).padStart(8, "0")}`;
const topics = (count: number, start = 0) =>
  Array.from({ length: count }, (_, index) => topic(start + index));

// How many of `candidates` deliver a publish to `ws`.
function reachableTopics(
  broker: InstanceType<typeof SignalBroker>,
  ws: FakeSocket,
  candidates: string[],
) {
  const publisher = new FakeSocket();
  let reached = 0;
  for (const candidate of candidates) {
    const before = ws.sent.length;
    send(broker, publisher, { type: "publish", topic: candidate, data: {} });
    if (ws.sent.length > before) {
      reached += 1;
    }
  }
  return reached;
}

type Attack = {
  name: string;
  run: (broker: InstanceType<typeof SignalBroker>, ws: FakeSocket) => void;
};

const ATTACKS: Attack[] = [
  {
    name: "one subscribe with a sweep of topics",
    run(broker, ws) {
      send(broker, ws, { type: "subscribe", topics: topics(SWEEP) });
    },
  },
  {
    name: "many subscribes adding up past the cap",
    run(broker, ws) {
      for (let index = 0; index < SWEEP; index++) {
        send(broker, ws, { type: "subscribe", topics: [topic(index)] });
      }
    },
  },
  {
    name: "batches adding up past the cap",
    run(broker, ws) {
      for (let start = 0; start < SWEEP; start += 10) {
        send(broker, ws, { type: "subscribe", topics: topics(10, start) });
      }
    },
  },
];

describe("signaling broker subscription bounds", () => {
  for (const attack of ATTACKS) {
    it(`rejects or truncates ${attack.name}`, () => {
      const broker = createBroker();
      const ws = new FakeSocket();
      attack.run(broker, ws);
      const reached = reachableTopics(broker, ws, topics(SWEEP));
      assert.ok(
        reached <= CEILING,
        `the socket receives announces from ${reached} of ${SWEEP} topics`,
      );
    });
  }

  it("still relays a normal client's room", () => {
    const broker = createBroker();
    const host = new FakeSocket();
    const guest = new FakeSocket();
    send(broker, host, { type: "subscribe", topics: [topic(1)] });
    send(broker, guest, { type: "subscribe", topics: [topic(1)] });
    send(broker, guest, { type: "publish", topic: topic(1), data: "hi" });
    assert.equal(host.closed, null);
    assert.equal(host.sent.length, 1);
    assert.equal(JSON.parse(host.sent[0]).data, "hi");
  });

  it("does not count a topic the socket already has", () => {
    const broker = createBroker();
    const ws = new FakeSocket();
    for (let index = 0; index < SWEEP; index++) {
      send(broker, ws, { type: "subscribe", topics: [topic(1), topic(2)] });
    }
    assert.equal(ws.closed, null);
    assert.equal(reachableTopics(broker, ws, [topic(1), topic(2)]), 2);
  });
});
