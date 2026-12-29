import { emitConnectionState, setLastError } from "./collaboration-connection.ts";
import { PEER_UNREACHABLE_MESSAGE } from "./collaboration-diagnostics.ts";
import {
  type BaseControllerContext,
  PEER_CONNECT_TIMEOUT_MS,
  type PeerLike,
  type TrackedPeer,
} from "./collaboration-types.ts";

function describeError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isConnectionFailure(code: unknown) {
  return (
    code === "ERR_ICE_CONNECTION_FAILURE" || code === "ERR_CONNECTION_FAILURE"
  );
}

function untrackPeer(ctx: BaseControllerContext, peerId: string) {
  const tracked = ctx.trackedPeers.get(peerId);
  if (!tracked) {
    return;
  }
  window.clearTimeout(tracked.stallTimer);
  tracked.detach();
  ctx.trackedPeers.delete(peerId);
}

export function untrackAllPeers(ctx: BaseControllerContext) {
  for (const peerId of Array.from(ctx.trackedPeers.keys())) {
    untrackPeer(ctx, peerId);
  }
}

// Subscribes to a peer's simple-peer events and returns the unsubscribe.
function watchPeer(
  ctx: BaseControllerContext,
  peerId: string,
  tracked: TrackedPeer,
) {
  const { peer } = tracked;
  const onConnect = () => {
    tracked.connected = true;
    tracked.stalled = false;
    window.clearTimeout(tracked.stallTimer);
    ctx.log("collaboration:peer:channel:open", { peerId });
    emitConnectionState(ctx);
  };
  const onIceStateChange = (
    iceConnectionState: string,
    iceGatheringState: string,
  ) => {
    ctx.log("collaboration:peer:ice", {
      peerId,
      iceConnectionState,
      iceGatheringState,
    });
  };
  const onError = (error: unknown) => {
    const code = (error as { code?: unknown } | null)?.code;
    ctx.log("collaboration:peer:error", {
      peerId,
      code,
      message: describeError(error),
    });
    if (isConnectionFailure(code)) {
      tracked.stalled = true;
      setLastError(
        ctx,
        `WebRTC connection failed. ${PEER_UNREACHABLE_MESSAGE}.`,
      );
    } else {
      setLastError(ctx, `Peer connection error: ${describeError(error)}`);
    }
  };
  const onClose = () => {
    ctx.log("collaboration:peer:close", { peerId });
  };
  peer.on("connect", onConnect);
  peer.on("iceStateChange", onIceStateChange);
  peer.on("error", onError);
  peer.on("close", onClose);
  return () => {
    peer.removeListener("connect", onConnect);
    peer.removeListener("iceStateChange", onIceStateChange);
    peer.removeListener("error", onError);
    peer.removeListener("close", onClose);
  };
}

function armPeerStallTimer(
  ctx: BaseControllerContext,
  peerId: string,
  tracked: TrackedPeer,
) {
  tracked.stallTimer = window.setTimeout(() => {
    if (!tracked.connected && ctx.trackedPeers.get(peerId) === tracked) {
      tracked.stalled = true;
      ctx.log("collaboration:peer:stalled", { peerId });
      setLastError(
        ctx,
        `A peer was found but no WebRTC connection opened within ${PEER_CONNECT_TIMEOUT_MS / 1000}s. ${PEER_UNREACHABLE_MESSAGE}.`,
      );
    }
  }, PEER_CONNECT_TIMEOUT_MS);
}

function trackPeer(ctx: BaseControllerContext, peerId: string, peer: PeerLike) {
  ctx.log("collaboration:peer:discovered", { peerId });
  const tracked: TrackedPeer = {
    peer,
    connected: peer.connected,
    stalled: false,
    stallTimer: 0,
    detach: () => {},
  };
  tracked.detach = watchPeer(ctx, peerId, tracked);
  if (!tracked.connected) {
    armPeerStallTimer(ctx, peerId, tracked);
  }
  ctx.trackedPeers.set(peerId, tracked);
}

// y-webrtc emits "peers" when a peer is discovered or closes, not when its
// connection opens, so each simple-peer instance is watched directly.
export function syncTrackedPeers(ctx: BaseControllerContext) {
  if (ctx.destroyed) {
    return;
  }
  const conns = ctx.provider.room?.webrtcConns;
  for (const [peerId, tracked] of Array.from(ctx.trackedPeers)) {
    if (conns?.get(peerId)?.peer !== tracked.peer) {
      untrackPeer(ctx, peerId);
    }
  }
  conns?.forEach((conn, peerId) => {
    if (!ctx.trackedPeers.has(peerId)) {
      trackPeer(ctx, peerId, conn.peer as PeerLike);
    }
  });
}
