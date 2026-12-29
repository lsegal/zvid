import type { WebrtcProvider } from "y-webrtc";
import type * as Y from "yjs";
import type {
  CollaborationDiagnostics,
  CollaborationRole,
} from "./collaboration-diagnostics";
import type {
  MediaRequestOptions,
  MediaResolver,
  MediaTransport,
} from "./collaboration-media";
import type { EndpointPolicy } from "./endpoint-policy.ts";

// No signaling server connected within this long is reported as unreachable.
export const SIGNALING_TIMEOUT_MS = 10000;
// A discovered peer whose WebRTC connection hasn't opened within this long is
// reported as unreachable; usually NAT that needs TURN.
export const PEER_CONNECT_TIMEOUT_MS = 15000;
// A guest that has found no host within this long is told so.
export const HOST_TIMEOUT_MS = 20000;
// A guest whose host's awareness state has been gone this long is told the
// host left. The state drops at once when the host's page unloads, or after
// y-protocols' 30 s outdated timeout when it crashes or loses its network; a
// host that reloads its share comes back well within this.
export const HOST_LEFT_MS = 15000;
// How long a host that ends its share stays in the room so the "share ended"
// awareness update reaches guests before the connections close.
export const SHARE_END_FLUSH_MS = 400;

export type CollaboratorPresence = {
  clientId: number;
  name: string;
  color: string;
  cursor?: {
    x: number;
    y: number;
  };
  isLocal: boolean;
};

export type CollaborationConnectionState = {
  connected: boolean;
  peerCount: number;
  mediaPeerCount: number;
  collaborators: CollaboratorPresence[];
  diagnostics: CollaborationDiagnostics;
};

export type CollaborationUser = {
  name: string;
  color: string;
};

export type CollaborationCursor = {
  x: number;
  y: number;
};

export type CollaborationAwarenessState = {
  user?: Partial<CollaborationUser>;
  cursor?: Partial<CollaborationCursor> | null;
  // Set by a host that clicked Stop Share, just before it leaves the room.
  shareEnded?: boolean;
  role?: CollaborationRole;
};

export type CollaborationLog = (event: string, payload?: unknown) => void;

export type CollaborationControllerOptions<T extends Record<string, unknown>> =
  {
    roomName: string;
    password?: string;
    signalingUrls?: string[];
    // The servers signalingUrls may name; others are dropped.
    signalingPolicy?: EndpointPolicy;
    // The host publishes its project when the room is empty; a guest only
    // ever adopts the room's state, so a guest that connects slowly can't
    // overwrite the host's project with its own.
    role: CollaborationRole;
    iceServers?: RTCIceServer[];
    log?: CollaborationLog;
    initialState: T;
    bootstrapState: T;
    user: CollaborationUser;
    onRemoteState(state: T): void;
    onConnectionState(state: CollaborationConnectionState): void;
    // Called once on a guest when the host stops sharing.
    onShareEnded?(): void;
    resolveMedia?: MediaResolver;
  };

export type CollaborationController<T extends Record<string, unknown>> = {
  pushState(state: T): void;
  updateUser(user: CollaborationUser): void;
  updateCursor(cursor: CollaborationCursor | null): void;
  requestMedia(
    mediaId: string,
    options?: MediaRequestOptions,
  ): Promise<Blob | null>;
  // Tells guests the share ended, then leaves the room. The controller stops
  // reporting state at once; its connections close shortly after.
  endShare(): void;
  destroy(): void;
};

export type PeerLike = {
  connected: boolean;
  on(event: string, listener: (...args: never[]) => void): void;
  removeListener(event: string, listener: (...args: never[]) => void): void;
};

export type TrackedPeer = {
  peer: PeerLike;
  connected: boolean;
  stalled: boolean;
  stallTimer: number;
  detach(): void;
};

// Shared mutable state of one collaboration controller, passed to the
// helpers in the sibling `collaboration-*` modules.
export type ControllerContext<T extends Record<string, unknown>> = {
  options: CollaborationControllerOptions<T>;
  doc: Y.Doc;
  root: Y.Map<unknown>;
  localOrigin: symbol;
  provider: WebrtcProvider;
  media: MediaTransport;
  log: CollaborationLog;
  isHost: boolean;
  destroyed: boolean;
  bootstrapped: boolean;
  bootstrapTimer: number;
  latestBootstrapState: T;
  signalingTimedOut: boolean;
  hostTimedOut: boolean;
  hostSeen: boolean;
  hostLeft: boolean;
  hostLeftTimer: number;
  shareEndedNotified: boolean;
  lastError: string | null;
  trackedPeers: Map<string, TrackedPeer>;
};

// Any controller context, for helpers that do not touch the project state.
export type BaseControllerContext = ControllerContext<Record<string, unknown>>;
