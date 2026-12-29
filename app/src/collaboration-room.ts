import { WebrtcProvider } from "y-webrtc";
import type * as Y from "yjs";
import { emitConnectionState, setLastError } from "./collaboration-connection";
import { checkHostPresence, checkShareEnded } from "./collaboration-host";
import { syncTrackedPeers, untrackAllPeers } from "./collaboration-peers";
import { handleProviderSynced } from "./collaboration-sync";
import {
  type BaseControllerContext,
  type CollaborationControllerOptions,
  type CollaborationLog,
  type ControllerContext,
  SIGNALING_TIMEOUT_MS,
} from "./collaboration-types";
import { allowedEndpoints } from "./endpoint-policy.ts";
import { requireShareSecret } from "./share-invite.ts";
import {
  BUILT_IN_SIGNALING_URLS,
  signalingEndpointPolicy,
} from "./signaling-servers.ts";

function nonEmpty(urls: string[] | undefined) {
  return urls && urls.length > 0 ? urls : undefined;
}

export function createRoomProvider<T extends Record<string, unknown>>(
  options: CollaborationControllerOptions<T>,
  doc: Y.Doc,
  log: CollaborationLog,
) {
  const provider = new WebrtcProvider(options.roomName, doc, {
    password: requireShareSecret(options.password),
    signaling: allowedEndpoints(
      nonEmpty(options.signalingUrls) ?? BUILT_IN_SIGNALING_URLS,
      options.signalingPolicy ?? signalingEndpointPolicy(),
    ),
    peerOpts: options.iceServers
      ? { config: { iceServers: options.iceServers } }
      : undefined,
  });

  log("collaboration:room:join", {
    room: options.roomName,
    role: options.role,
    signaling: provider.signalingUrls,
    iceServers: options.iceServers?.map((server) => server.urls),
  });
  return provider;
}

// Signaling sockets are shared by every provider on the page, so these
// listeners are removed again on destroy.
export function watchSignaling(ctx: BaseControllerContext) {
  return ctx.provider.signalingConns.map((conn) => {
    const onConnect = () => {
      ctx.log("collaboration:signaling:connect", { url: conn.url });
      emitConnectionState(ctx);
    };
    const onDisconnect = () => {
      ctx.log("collaboration:signaling:close", { url: conn.url });
      emitConnectionState(ctx);
    };
    conn.on("connect", onConnect);
    conn.on("disconnect", onDisconnect);
    return () => {
      conn.off("connect", onConnect);
      conn.off("disconnect", onDisconnect);
    };
  });
}

export function startSignalingTimer(ctx: BaseControllerContext) {
  const { provider } = ctx;
  return window.setTimeout(() => {
    if (!provider.signalingConns.some((conn) => conn.connected)) {
      ctx.signalingTimedOut = true;
      ctx.log("collaboration:signaling:timeout", {
        urls: provider.signalingUrls,
      });
      setLastError(
        ctx,
        `No signaling server reachable (${provider.signalingUrls.join(", ")}).`,
      );
    }
  }, SIGNALING_TIMEOUT_MS);
}

export function watchProvider<T extends Record<string, unknown>>(
  ctx: ControllerContext<T>,
) {
  const { provider } = ctx;
  provider.on("status", () => {
    syncTrackedPeers(ctx);
    emitConnectionState(ctx);
  });
  provider.on("peers", (event) => {
    syncTrackedPeers(ctx);
    ctx.log("collaboration:peers", {
      added: event.added,
      removed: event.removed,
      webrtcPeers: ctx.trackedPeers.size,
      sameBrowserPeers: event.bcPeers.length,
    });
    emitConnectionState(ctx);
  });
  provider.awareness.on("change", () => {
    checkShareEnded(ctx);
    checkHostPresence(ctx);
    emitConnectionState(ctx);
  });
  provider.on("synced", () => handleProviderSynced(ctx));
}

export function leaveRoom(
  ctx: BaseControllerContext,
  signalingCleanups: (() => void)[],
) {
  untrackAllPeers(ctx);
  for (const cleanup of signalingCleanups) {
    cleanup();
  }
  ctx.media.destroy();
  ctx.provider.awareness.setLocalState(null);
  // provider.destroy() (via doc.destroy) leaves the shared signaling
  // sockets open; disconnect closes them once no provider uses them.
  ctx.provider.disconnect();
  ctx.doc.destroy();
  ctx.log("collaboration:room:leave", { room: ctx.options.roomName });
}
