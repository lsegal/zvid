import { emitConnectionState } from "./collaboration-connection";
import { applyStateToRoot, materializeState } from "./collaboration-json";
import type {
  BaseControllerContext,
  ControllerContext,
} from "./collaboration-types";

type Ctx<T extends Record<string, unknown>> = ControllerContext<T>;

function emitRemoteState<T extends Record<string, unknown>>(ctx: Ctx<T>) {
  if (ctx.destroyed) {
    return;
  }

  ctx.options.onRemoteState(
    materializeState(ctx.root, ctx.options.initialState),
  );
}

function markSynced(ctx: BaseControllerContext, source: string) {
  if (ctx.bootstrapped) {
    return;
  }
  ctx.bootstrapped = true;
  window.clearTimeout(ctx.bootstrapTimer);
  ctx.log("collaboration:sync:first", { source, keys: ctx.root.size });
}

function writeState<T extends Record<string, unknown>>(ctx: Ctx<T>, state: T) {
  ctx.doc.transact(() => {
    applyStateToRoot(ctx.root, state);
  }, ctx.localOrigin);
}

function bootstrapFromCurrentRoom<T extends Record<string, unknown>>(
  ctx: Ctx<T>,
) {
  if (ctx.destroyed || ctx.bootstrapped) {
    return;
  }

  if (ctx.root.size === 0) {
    markSynced(ctx, "host");
    writeState(ctx, ctx.latestBootstrapState);
  } else {
    markSynced(ctx, "room");
    emitRemoteState(ctx);
  }
  emitConnectionState(ctx);
}

// Only the host seeds an empty room, after giving an existing room (a host
// reloading its own share) a moment to arrive.
export function startBootstrapTimer<T extends Record<string, unknown>>(
  ctx: Ctx<T>,
) {
  return ctx.isHost
    ? window.setTimeout(() => bootstrapFromCurrentRoom(ctx), 1200)
    : 0;
}

export function observeRoot<T extends Record<string, unknown>>(ctx: Ctx<T>) {
  ctx.root.observe((_event, transaction) => {
    if (ctx.destroyed || transaction.origin === ctx.localOrigin) {
      return;
    }

    markSynced(ctx, "peer");
    emitRemoteState(ctx);
    emitConnectionState(ctx);
  });
}

export function handleProviderSynced<T extends Record<string, unknown>>(
  ctx: Ctx<T>,
) {
  if (!ctx.bootstrapped && ctx.root.size > 0) {
    markSynced(ctx, "room");
    emitRemoteState(ctx);
  }
  emitConnectionState(ctx);
}

export function pushState<T extends Record<string, unknown>>(
  ctx: Ctx<T>,
  state: T,
) {
  ctx.latestBootstrapState = state;
  if (ctx.destroyed || !ctx.bootstrapped) {
    return;
  }
  writeState(ctx, state);
}
