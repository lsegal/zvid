import { syncPeers } from "./collaboration-media-channel";
import { closePeer } from "./collaboration-media-peer";
import { requestMedia } from "./collaboration-media-request";
import type {
  MediaContext,
  MediaTransport,
  MediaTransportOptions,
} from "./collaboration-media-types";

export type {
  MediaRequestOptions,
  MediaResolver,
  MediaTransport,
} from "./collaboration-media-types";

// Peer-to-peer media transfer over a negotiated data channel next to each
// y-webrtc connection. The protocol lives in the `collaboration-media-*`
// sibling modules.
export function createMediaTransport(
  options: MediaTransportOptions,
): MediaTransport {
  const { provider } = options;
  const ctx: MediaContext = {
    options,
    log: options.log ?? (() => {}),
    peers: new Map(),
    nextReq: 1,
    destroyed: false,
  };

  const onPeers = () => syncPeers(ctx);
  provider.on("peers", onPeers);
  provider.on("status", onPeers);
  syncPeers(ctx);

  return {
    get mediaPeerCount() {
      let count = 0;
      for (const mediaPeer of ctx.peers.values()) {
        if (mediaPeer.ready) {
          count += 1;
        }
      }
      return count;
    },

    requestMedia(mediaId, requestOptions = {}) {
      return requestMedia(ctx, mediaId, requestOptions);
    },

    destroy() {
      if (ctx.destroyed) {
        return;
      }
      ctx.destroyed = true;
      provider.off("peers", onPeers);
      provider.off("status", onPeers);
      const reason = new Error("Collaboration has been closed.");
      for (const mediaPeer of Array.from(ctx.peers.values())) {
        closePeer(ctx, mediaPeer, reason);
      }
    },
  };
}
