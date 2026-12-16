import { syncPeers } from "./collaboration-media-channel";
import {
  armStallTimer,
  finishIncoming,
  sendControl,
  waitForReady,
} from "./collaboration-media-peer";
import {
  abortReason,
  type IncomingTransfer,
  type MediaContext,
  type MediaPeer,
  type MediaRequestOptions,
} from "./collaboration-media-types";

function takeReq(ctx: MediaContext) {
  const req = ctx.nextReq;
  ctx.nextReq = ctx.nextReq >= 0xffffffff ? 1 : ctx.nextReq + 1;
  return req;
}

function requestFromPeer(
  ctx: MediaContext,
  mediaPeer: MediaPeer,
  mediaId: string,
  requestOptions: MediaRequestOptions,
) {
  return new Promise<Blob | null>((resolve, reject) => {
    const { signal } = requestOptions;
    const req = takeReq(ctx);
    const onAbort = () => {
      if (finishIncoming(mediaPeer, req)) {
        sendControl(mediaPeer, { t: "cancel", req });
        transfer.reject(abortReason(signal as AbortSignal));
      }
    };
    const transfer: IncomingTransfer = {
      resolve(blob) {
        signal?.removeEventListener("abort", onAbort);
        resolve(blob);
      },
      reject(error) {
        signal?.removeEventListener("abort", onAbort);
        reject(error);
      },
      onProgress: requestOptions.onProgress,
      chunks: [],
      received: 0,
      size: 0,
      type: "",
      hasMeta: false,
      stallTimer: 0,
    };
    mediaPeer.incoming.set(req, transfer);
    signal?.addEventListener("abort", onAbort);
    ctx.log("collaboration:media:request:start", {
      peerId: mediaPeer.peerId,
      mediaId,
    });
    armStallTimer(mediaPeer, req, transfer);
    if (!sendControl(mediaPeer, { t: "want", req, id: mediaId })) {
      finishIncoming(mediaPeer, req);
      transfer.reject(new Error("Media channel is not open."));
    }
  });
}

function assertCanRequest(ctx: MediaContext, signal?: AbortSignal) {
  if (ctx.destroyed) {
    throw new Error("Collaboration has been closed.");
  }
  if (signal?.aborted) {
    throw abortReason(signal);
  }
}

// Picks the next untried peer, preferring those whose media channel is
// already open.
function nextCandidate(ctx: MediaContext, tried: Set<MediaPeer>) {
  const candidates = Array.from(ctx.peers.values()).filter(
    (mediaPeer) => !tried.has(mediaPeer),
  );
  return candidates.find((candidate) => candidate.ready) ?? candidates[0];
}

// Asks one peer for the media. Resolves null when that peer could not
// provide it and the next peer should be tried.
async function tryPeer(
  ctx: MediaContext,
  mediaPeer: MediaPeer,
  mediaId: string,
  requestOptions: MediaRequestOptions,
) {
  const { signal } = requestOptions;
  try {
    await waitForReady(mediaPeer, signal);
    const blob = await requestFromPeer(ctx, mediaPeer, mediaId, requestOptions);
    ctx.log("collaboration:media:request:end", {
      peerId: mediaPeer.peerId,
      mediaId,
      size: blob?.size ?? null,
    });
    return blob;
  } catch (error) {
    if (signal?.aborted) {
      throw abortReason(signal);
    }
    if (ctx.destroyed) {
      throw error;
    }
    return null;
  }
}

export async function requestMedia(
  ctx: MediaContext,
  mediaId: string,
  requestOptions: MediaRequestOptions,
) {
  const tried = new Set<MediaPeer>();
  while (true) {
    assertCanRequest(ctx, requestOptions.signal);
    syncPeers(ctx);
    const mediaPeer = nextCandidate(ctx, tried);
    if (!mediaPeer) {
      return null;
    }
    tried.add(mediaPeer);
    const blob = await tryPeer(ctx, mediaPeer, mediaId, requestOptions);
    if (blob) {
      return blob;
    }
  }
}
