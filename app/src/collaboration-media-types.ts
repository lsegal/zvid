import type { WebrtcProvider } from "y-webrtc";

export type MediaResolver = (mediaId: string) => Promise<Blob | null>;

export type MediaRequestOptions = {
  signal?: AbortSignal;
  onProgress?(received: number, total: number): void;
};

export type MediaTransport = {
  requestMedia(
    mediaId: string,
    options?: MediaRequestOptions,
  ): Promise<Blob | null>;
  readonly mediaPeerCount: number;
  destroy(): void;
};

export type MediaTransportOptions = {
  provider: WebrtcProvider;
  resolveMedia?: MediaResolver;
  onChange(): void;
  log?(event: string, payload?: unknown): void;
};

export type ControlMessage =
  | { t: "hello"; ack?: boolean }
  | { t: "want"; req: number; id: string }
  | { t: "cancel"; req: number }
  | { t: "meta"; req: number; size: number; type: string }
  | { t: "miss"; req: number }
  | { t: "end"; req: number }
  | { t: "err"; req: number; message: string };

export const CHANNEL_LABEL = "zvid-media";
// Fixed high id so it never collides with simple-peer's auto-assigned channel.
export const CHANNEL_ID = 1001;
export const CHUNK_SIZE = 64 * 1024;
export const READ_SIZE = 16 * CHUNK_SIZE;
export const HEADER_SIZE = 4;
export const BUFFERED_LOW_THRESHOLD = 1024 * 1024;
export const BUFFERED_HIGH_THRESHOLD = 4 * 1024 * 1024;
export const CHANNEL_OPEN_TIMEOUT_MS = 5000;
export const TRANSFER_STALL_TIMEOUT_MS = 15000;
export const MAX_OUTGOING_TRANSFERS = 2;

export type SimplePeerLike = {
  connected: boolean;
  destroyed: boolean;
  _pc: RTCPeerConnection | null;
  on(event: "connect" | "close", listener: () => void): void;
  removeListener(event: "connect" | "close", listener: () => void): void;
};

export type IncomingTransfer = {
  resolve(blob: Blob | null): void;
  reject(error: unknown): void;
  onProgress?(received: number, total: number): void;
  chunks: ArrayBuffer[];
  received: number;
  size: number;
  type: string;
  hasMeta: boolean;
  stallTimer: number;
};

export type OutgoingTransfer = {
  req: number;
  id: string;
  canceled: boolean;
};

export type MediaPeer = {
  peerId: string;
  peer: SimplePeerLike;
  channel: RTCDataChannel | null;
  ready: boolean;
  closed: boolean;
  readyWaiters: Set<{ resolve(): void; reject(error: unknown): void }>;
  incoming: Map<number, IncomingTransfer>;
  outgoing: Map<number, OutgoingTransfer>;
  queue: OutgoingTransfer[];
  activeOutgoing: number;
  onConnect(): void;
  onClose(): void;
};

// Shared mutable state of one media transport, passed to the helpers in the
// sibling `collaboration-media-*` modules.
export type MediaContext = {
  options: MediaTransportOptions;
  log(event: string, payload?: unknown): void;
  peers: Map<string, MediaPeer>;
  nextReq: number;
  destroyed: boolean;
};

/**
 * y-webrtc does not expose its peer connections, and its own data channel only
 * accepts y-protocols messages. Media rides on a separate negotiated channel on
 * the same RTCPeerConnection, so we reach into `provider.room.webrtcConns` for
 * each simple-peer instance (`conn.peer`) and its connection (`peer._pc`).
 * BroadcastChannel peers (`room.bcConns`) share IndexedDB and are skipped.
 */
export function getWebrtcPeers(provider: WebrtcProvider) {
  const peers = new Map<string, SimplePeerLike>();
  provider.room?.webrtcConns.forEach((conn, peerId) => {
    peers.set(peerId, conn.peer as SimplePeerLike);
  });
  return peers;
}

export function abortReason(signal: AbortSignal) {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

export function parseControlMessage(data: string): ControlMessage | null {
  try {
    const message = JSON.parse(data) as ControlMessage;
    return message && typeof message === "object" && "t" in message
      ? message
      : null;
  } catch {
    return null;
  }
}
