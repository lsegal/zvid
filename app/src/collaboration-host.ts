import { emitConnectionState } from "./collaboration-connection";
import { someRemoteState } from "./collaboration-presence";
import {
  type BaseControllerContext,
  HOST_LEFT_MS,
  HOST_TIMEOUT_MS,
} from "./collaboration-types";

export function checkShareEnded(ctx: BaseControllerContext) {
  if (ctx.destroyed || ctx.isHost || ctx.shareEndedNotified) {
    return;
  }
  if (!someRemoteState(ctx, (state) => state.shareEnded === true)) {
    return;
  }
  ctx.shareEndedNotified = true;
  ctx.log("collaboration:share:ended", { room: ctx.options.roomName });
  // Outside the awareness event, since the handler destroys this controller.
  queueMicrotask(() => ctx.options.onShareEnded?.());
}

function markHostPresent(ctx: BaseControllerContext) {
  ctx.hostSeen = true;
  window.clearTimeout(ctx.hostLeftTimer);
  ctx.hostLeftTimer = 0;
  if (ctx.hostLeft) {
    ctx.hostLeft = false;
    ctx.log("collaboration:host:back", { room: ctx.options.roomName });
  }
}

function canStartHostLeftTimer(ctx: BaseControllerContext) {
  return ctx.hostSeen && !ctx.hostLeft && !ctx.hostLeftTimer;
}

// Only hosts that publish their role are watched, so a guest of an older
// host never reports it gone.
export function checkHostPresence(ctx: BaseControllerContext) {
  if (ctx.destroyed || ctx.isHost) {
    return;
  }
  if (someRemoteState(ctx, (state) => state.role === "host")) {
    markHostPresent(ctx);
    return;
  }
  if (!canStartHostLeftTimer(ctx)) {
    return;
  }
  ctx.hostLeftTimer = window.setTimeout(() => {
    ctx.hostLeftTimer = 0;
    ctx.hostLeft = true;
    ctx.log("collaboration:host:left", { room: ctx.options.roomName });
    emitConnectionState(ctx);
  }, HOST_LEFT_MS);
}

// A guest that finds no host in time is told so.
export function startHostTimer(ctx: BaseControllerContext) {
  if (ctx.isHost) {
    return 0;
  }
  return window.setTimeout(() => {
    if (!ctx.bootstrapped && ctx.trackedPeers.size === 0) {
      ctx.hostTimedOut = true;
      ctx.log("collaboration:host:timeout", { room: ctx.options.roomName });
      emitConnectionState(ctx);
    }
  }, HOST_TIMEOUT_MS);
}
