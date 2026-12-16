import * as Y from "yjs";
import { emitConnectionState } from "./collaboration-connection";
import { startHostTimer } from "./collaboration-host";
import { createMediaTransport } from "./collaboration-media";
import {
  createRoomProvider,
  leaveRoom,
  startSignalingTimer,
  watchProvider,
  watchSignaling,
} from "./collaboration-room";
import {
  observeRoot,
  pushState,
  startBootstrapTimer,
} from "./collaboration-sync";
import {
  type CollaborationController,
  type CollaborationControllerOptions,
  type CollaborationLog,
  type ControllerContext,
  SHARE_END_FLUSH_MS,
} from "./collaboration-types";

export type {
  CollaborationConnectionState,
  CollaborationController,
  CollaboratorPresence,
} from "./collaboration-types";

export function createCollaborationController<
  T extends Record<string, unknown>,
>(options: CollaborationControllerOptions<T>): CollaborationController<T> {
  const doc = new Y.Doc();
  const log: CollaborationLog = options.log ?? (() => {});
  const provider = createRoomProvider(options, doc, log);
  const ctx: ControllerContext<T> = {
    options,
    doc,
    root: doc.getMap("project"),
    localOrigin: Symbol("zvid-collaboration-local"),
    provider,
    media: createMediaTransport({
      provider,
      resolveMedia: options.resolveMedia,
      onChange: () => emitConnectionState(ctx),
      log,
    }),
    log,
    isHost: options.role === "host",
    destroyed: false,
    bootstrapped: false,
    bootstrapTimer: 0,
    latestBootstrapState: options.bootstrapState,
    signalingTimedOut: false,
    hostTimedOut: false,
    hostSeen: false,
    hostLeft: false,
    hostLeftTimer: 0,
    shareEndedNotified: false,
    lastError: null,
    trackedPeers: new Map(),
  };

  ctx.bootstrapTimer = startBootstrapTimer(ctx);
  observeRoot(ctx);
  const signalingCleanups = watchSignaling(ctx);
  const signalingTimer = startSignalingTimer(ctx);
  const hostTimer = startHostTimer(ctx);
  watchProvider(ctx);

  provider.awareness.setLocalStateField("user", options.user);
  provider.awareness.setLocalStateField("role", options.role);
  emitConnectionState(ctx);

  const clearTimers = () => {
    window.clearTimeout(ctx.bootstrapTimer);
    window.clearTimeout(signalingTimer);
    window.clearTimeout(hostTimer);
    window.clearTimeout(ctx.hostLeftTimer);
  };
  const teardown = () => leaveRoom(ctx, signalingCleanups);

  return {
    pushState(state) {
      pushState(ctx, state);
    },

    updateUser(user) {
      if (ctx.destroyed) {
        return;
      }

      provider.awareness.setLocalStateField("user", user);
      emitConnectionState(ctx);
    },

    updateCursor(cursor) {
      if (ctx.destroyed) {
        return;
      }

      provider.awareness.setLocalStateField("cursor", cursor);
    },

    requestMedia(mediaId, requestOptions) {
      return ctx.media.requestMedia(mediaId, requestOptions);
    },

    endShare() {
      if (ctx.destroyed) {
        return;
      }
      ctx.destroyed = true;
      clearTimers();
      provider.awareness.setLocalStateField("shareEnded", true);
      log("collaboration:share:end", { room: options.roomName });
      window.setTimeout(teardown, SHARE_END_FLUSH_MS);
    },

    destroy() {
      if (ctx.destroyed) {
        return;
      }
      ctx.destroyed = true;
      clearTimers();
      teardown();
    },
  };
}
