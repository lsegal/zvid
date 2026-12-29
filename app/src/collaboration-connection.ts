import type { CollaborationDiagnostics } from "./collaboration-diagnostics";
import { mapCollaborators } from "./collaboration-presence.ts";
import type { BaseControllerContext } from "./collaboration-types";

function countPeers(ctx: BaseControllerContext) {
  let peersConnected = 0;
  let peersStalled = 0;
  for (const tracked of ctx.trackedPeers.values()) {
    if (tracked.connected) {
      peersConnected += 1;
    } else if (tracked.stalled) {
      peersStalled += 1;
    }
  }
  return { peersConnected, peersStalled };
}

function getDiagnostics(ctx: BaseControllerContext): CollaborationDiagnostics {
  const { provider } = ctx;
  return {
    signaling: provider.signalingConns.map((conn) => ({
      url: conn.url,
      connected: conn.connected,
    })),
    signalingTimedOut: ctx.signalingTimedOut,
    peersFound: ctx.trackedPeers.size,
    ...countPeers(ctx),
    sameBrowserPeers: provider.room?.bcConns.size ?? 0,
    synced: ctx.bootstrapped,
    hostTimedOut: ctx.hostTimedOut,
    hostLeft: ctx.hostLeft,
    lastError: ctx.lastError,
  };
}

export function emitConnectionState(ctx: BaseControllerContext) {
  if (ctx.destroyed) {
    return;
  }

  const collaborators = mapCollaborators(ctx.provider);
  ctx.options.onConnectionState({
    connected: ctx.provider.connected,
    peerCount: collaborators.filter((collaborator) => !collaborator.isLocal)
      .length,
    mediaPeerCount: ctx.media.mediaPeerCount,
    collaborators,
    diagnostics: getDiagnostics(ctx),
  });
}

export function setLastError(ctx: BaseControllerContext, message: string) {
  ctx.lastError = message;
  emitConnectionState(ctx);
}
