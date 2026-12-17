import {
  PEER_MEDIA_REVEAL_MS,
  PEER_MEDIA_STATUS_INTERVAL_MS,
} from "../app/constants.ts";
import type { ProjectState } from "../app/types.ts";
import { logClient } from "../app/util.ts";
import type { CollaborationController } from "../collaboration";
import {
  withoutRemoteMediaProgress,
  withRemoteMediaProgress,
} from "../remote-media-sync.ts";
import type { PeerMediaInputs, PeerMediaStateResult } from "./usePeerMedia.ts";

// One media file requested from the peers.
export type PeerMediaTransfer = {
  controller: CollaborationController<ProjectState>;
  mediaId: string;
  // The media's name, for status messages.
  name: string;
  // Remembers that no peer had the media.
  recordMiss: () => void;
};

export type PeerMediaTransferDeps = Pick<
  PeerMediaInputs,
  | "mediaHydrationInFlightRef"
  | "setLocalMediaOverride"
  | "adoptMediaBlob"
  | "setMediaHydrationTick"
  | "setStatus"
> &
  Pick<
    PeerMediaStateResult,
    "setRemoteMediaProgress" | "setRevealedMediaIds"
  > & {
    // The transfers in flight, by media id.
    transfers: Map<string, AbortController>;
  };

// Marks the media just received for a while, so its clips cross-fade in.
function revealMedia(
  mediaId: string,
  setRevealedMediaIds: PeerMediaStateResult["setRevealedMediaIds"],
) {
  setRevealedMediaIds((ids) => new Set(ids).add(mediaId));
  window.setTimeout(() => {
    setRevealedMediaIds((ids) => {
      if (!ids.has(mediaId)) {
        return ids;
      }
      const next = new Set(ids);
      next.delete(mediaId);
      return next;
    });
  }, PEER_MEDIA_REVEAL_MS);
}

// Requests the media from the peers and adopts it once received, showing
// its progress at most every PEER_MEDIA_STATUS_INTERVAL_MS.
async function receivePeerMedia(
  { controller, mediaId, name, recordMiss }: PeerMediaTransfer,
  abortController: AbortController,
  deps: PeerMediaTransferDeps,
) {
  const {
    transfers,
    setLocalMediaOverride,
    setRemoteMediaProgress,
    setStatus,
  } = deps;
  let receiving = false;
  let progressAt = 0;
  try {
    const blob = await controller.requestMedia(mediaId, {
      signal: abortController.signal,
      onProgress(received, total) {
        const now = performance.now();
        if (receiving && now - progressAt < PEER_MEDIA_STATUS_INTERVAL_MS) {
          return;
        }
        receiving = true;
        progressAt = now;
        setRemoteMediaProgress((map) =>
          transfers.get(mediaId) === abortController
            ? withRemoteMediaProgress(map, mediaId, {
                source: "peer",
                phase: "receiving",
                received,
                total,
              })
            : map,
        );
      },
    });
    if (!blob) {
      recordMiss();
      setLocalMediaOverride(mediaId, { availability: "offline" });
      if (receiving && !abortController.signal.aborted) {
        setStatus(`Receiving ${name} from peer was interrupted.`);
      }
      return;
    }

    await deps.adoptMediaBlob(mediaId, blob);
    setStatus(`Received ${name} from peer.`);
    revealMedia(mediaId, deps.setRevealedMediaIds);
  } catch (error) {
    if (!abortController.signal.aborted) {
      const message = error instanceof Error ? error.message : String(error);
      logClient("media:peer:request:error", { mediaId, message });
      setStatus(`Failed to receive ${name} from peer: ${message}`);
      recordMiss();
    }
    setLocalMediaOverride(mediaId, { availability: "offline" });
  } finally {
    transfers.delete(mediaId);
    deps.mediaHydrationInFlightRef.current.delete(mediaId);
    setRemoteMediaProgress((map) => withoutRemoteMediaProgress(map, mediaId));
    deps.setMediaHydrationTick((tick) => tick + 1);
  }
}

// Starts receiving the media from the peers, in a transfer slot of its own.
export function startPeerMediaTransfer(
  transfer: PeerMediaTransfer,
  deps: PeerMediaTransferDeps,
) {
  const { mediaId } = transfer;
  const abortController = new AbortController();
  deps.transfers.set(mediaId, abortController);
  deps.mediaHydrationInFlightRef.current.add(mediaId);
  deps.setLocalMediaOverride(mediaId, { availability: "hydrating" });
  deps.setRemoteMediaProgress((map) =>
    withRemoteMediaProgress(map, mediaId, {
      source: "peer",
      phase: "receiving",
      received: 0,
      total: 0,
    }),
  );
  void receivePeerMedia(transfer, abortController, deps);
}
