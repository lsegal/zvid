import {
  abortReason,
  CHANNEL_OPEN_TIMEOUT_MS,
  type ControlMessage,
  type IncomingTransfer,
  type MediaContext,
  type MediaPeer,
  TRANSFER_STALL_TIMEOUT_MS,
} from "./collaboration-media-types";

export function send(mediaPeer: MediaPeer, data: string | ArrayBuffer) {
  const channel = mediaPeer.channel;
  if (channel?.readyState !== "open") {
    return false;
  }
  try {
    // RTCDataChannel.send is overloaded per payload type.
    if (typeof data === "string") {
      channel.send(data);
    } else {
      channel.send(data);
    }
    return true;
  } catch {
    return false;
  }
}

export function sendControl(mediaPeer: MediaPeer, message: ControlMessage) {
  return send(mediaPeer, JSON.stringify(message));
}

export function finishIncoming(mediaPeer: MediaPeer, req: number) {
  const transfer = mediaPeer.incoming.get(req);
  if (!transfer) {
    return undefined;
  }
  window.clearTimeout(transfer.stallTimer);
  mediaPeer.incoming.delete(req);
  return transfer;
}

// Drops an incoming transfer, tells the sender to stop, and rejects it.
export function cancelIncoming(
  mediaPeer: MediaPeer,
  req: number,
  transfer: IncomingTransfer,
  reason: unknown,
) {
  finishIncoming(mediaPeer, req);
  sendControl(mediaPeer, { t: "cancel", req });
  transfer.reject(reason);
}

export function armStallTimer(
  mediaPeer: MediaPeer,
  req: number,
  transfer: IncomingTransfer,
) {
  window.clearTimeout(transfer.stallTimer);
  transfer.stallTimer = window.setTimeout(() => {
    if (finishIncoming(mediaPeer, req)) {
      sendControl(mediaPeer, { t: "cancel", req });
      transfer.reject(new Error("Media transfer stalled."));
    }
  }, TRANSFER_STALL_TIMEOUT_MS);
}

function detachChannel(channel: RTCDataChannel) {
  channel.onopen = null;
  channel.onmessage = null;
  channel.onclose = null;
  channel.close();
}

function rejectPending(mediaPeer: MediaPeer, reason: Error) {
  for (const waiter of mediaPeer.readyWaiters) {
    waiter.reject(reason);
  }
  mediaPeer.readyWaiters.clear();
  for (const req of Array.from(mediaPeer.incoming.keys())) {
    finishIncoming(mediaPeer, req)?.reject(reason);
  }
  for (const transfer of mediaPeer.outgoing.values()) {
    transfer.canceled = true;
  }
  mediaPeer.outgoing.clear();
  mediaPeer.queue.length = 0;
}

export function closePeer(
  ctx: MediaContext,
  mediaPeer: MediaPeer,
  reason: Error,
) {
  if (mediaPeer.closed) {
    return;
  }
  const wasReady = mediaPeer.ready;
  mediaPeer.closed = true;
  mediaPeer.ready = false;
  mediaPeer.peer.removeListener("connect", mediaPeer.onConnect);
  mediaPeer.peer.removeListener("close", mediaPeer.onClose);
  if (mediaPeer.channel) {
    detachChannel(mediaPeer.channel);
  }
  rejectPending(mediaPeer, reason);
  if (ctx.peers.get(mediaPeer.peerId) === mediaPeer) {
    ctx.peers.delete(mediaPeer.peerId);
  }
  if (wasReady && !ctx.destroyed) {
    ctx.options.onChange();
  }
}

export function markReady(ctx: MediaContext, mediaPeer: MediaPeer) {
  if (mediaPeer.ready) {
    return;
  }
  mediaPeer.ready = true;
  for (const waiter of mediaPeer.readyWaiters) {
    waiter.resolve();
  }
  mediaPeer.readyWaiters.clear();
  ctx.options.onChange();
}

export function waitForReady(mediaPeer: MediaPeer, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (mediaPeer.ready) {
      resolve();
      return;
    }
    if (mediaPeer.closed) {
      reject(new Error("Peer disconnected."));
      return;
    }
    const cleanup = () => {
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      mediaPeer.readyWaiters.delete(waiter);
    };
    const waiter = {
      resolve() {
        cleanup();
        resolve();
      },
      reject(error: unknown) {
        cleanup();
        reject(error);
      },
    };
    const onAbort = () => waiter.reject(abortReason(signal as AbortSignal));
    const timer = window.setTimeout(
      () => waiter.reject(new Error("Media channel did not open in time.")),
      CHANNEL_OPEN_TIMEOUT_MS,
    );
    signal?.addEventListener("abort", onAbort);
    mediaPeer.readyWaiters.add(waiter);
  });
}
