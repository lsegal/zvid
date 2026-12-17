import type { AddressInfo } from "node:net";
import { type WebSocket, WebSocketServer } from "ws";

type SignalingMessage = {
  type?: unknown;
  topic?: unknown;
  topics?: unknown;
  clients?: number;
};

type Topics = Map<string, Set<WebSocket>>;

// What one connected socket's messages act on: every socket's topics, and
// the topics this socket subscribed to.
type Connection = {
  socket: WebSocket;
  topics: Topics;
  subscribed: Set<string>;
};

function parseMessage(raw: unknown): SignalingMessage | undefined {
  try {
    return JSON.parse(String(raw));
  } catch {
    return undefined;
  }
}

function messageTopics(message: SignalingMessage): unknown[] {
  return Array.isArray(message.topics) ? message.topics : [];
}

function subscribe(connection: Connection, message: SignalingMessage) {
  const { socket, topics, subscribed } = connection;
  for (const topic of messageTopics(message)) {
    if (typeof topic !== "string") continue;
    const receivers = topics.get(topic) ?? new Set();
    receivers.add(socket);
    topics.set(topic, receivers);
    subscribed.add(topic);
  }
}

function unsubscribe(connection: Connection, message: SignalingMessage) {
  const { socket, topics, subscribed } = connection;
  for (const topic of messageTopics(message)) {
    topics.get(topic as string)?.delete(socket);
    subscribed.delete(topic as string);
  }
}

function publish(connection: Connection, message: SignalingMessage) {
  const receivers =
    typeof message.topic === "string"
      ? connection.topics.get(message.topic)
      : undefined;
  if (!receivers) return;
  message.clients = receivers.size;
  const data = JSON.stringify(message);
  for (const receiver of receivers) {
    receiver.send(data);
  }
}

function ping(connection: Connection) {
  connection.socket.send(JSON.stringify({ type: "pong" }));
}

const HANDLERS: Record<
  string,
  (connection: Connection, message: SignalingMessage) => void
> = { subscribe, unsubscribe, publish, ping };

function handleMessage(connection: Connection, raw: unknown) {
  const message = parseMessage(raw);
  const handler =
    typeof message?.type === "string" && Object.hasOwn(HANDLERS, message.type)
      ? HANDLERS[message.type]
      : undefined;
  if (message && handler) {
    handler(connection, message);
  }
}

// Used by collaboration.spec.ts, which stays in Playwright: it needs a real
// signaling server.
//
// A local y-webrtc signaling server (the same subscribe/publish protocol as
// ../signaling and y-webrtc's bin/server.js), so browser tests don't depend on
// a public relay.
export async function startSignalingServer() {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const topics: Topics = new Map();

  server.on("connection", (socket) => {
    const connection = { socket, topics, subscribed: new Set<string>() };
    socket.on("message", (raw) => handleMessage(connection, raw));
    socket.on("close", () => {
      for (const topic of connection.subscribed) {
        topics.get(topic)?.delete(socket);
      }
    });
  });

  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of server.clients) {
          client.terminate();
        }
        server.close(() => resolve());
      }),
  };
}
