import { closePeer, sendControl } from "./collaboration-media-peer";
import {
  handleControlMessage,
  handleDataMessage,
} from "./collaboration-media-receive";
import {
  BUFFERED_LOW_THRESHOLD,
  CHANNEL_ID,
  CHANNEL_LABEL,
  getWebrtcPeers,
  type MediaContext,
  type MediaPeer,
  parseControlMessage,
  type SimplePeerLike,
} from "./collaboration-media-types";

function createChannel(pc: RTCPeerConnection) {
  try {
    return pc.createDataChannel(CHANNEL_LABEL, {
      negotiated: true,
      id: CHANNEL_ID,
      ordered: true,
    });
  } catch {
    return null;
  }
}

function handleMessage(
  ctx: MediaContext,
  mediaPeer: MediaPeer,
  event: MessageEvent,
) {
  if (typeof event.data === "string") {
    const message = parseControlMessage(event.data);
    if (message) {
      handleControlMessage(ctx, mediaPeer, message);
    }
  } else if (event.data instanceof ArrayBuffer) {
    handleDataMessage(mediaPeer, event.data);
  }
}

function openChannel(ctx: MediaContext, mediaPeer: MediaPeer) {
  const pc = mediaPeer.peer._pc;
  if (mediaPeer.closed || mediaPeer.channel || !pc) {
    return;
  }
  // Both sides create the same negotiated channel once simple-peer's own
  // channel is up, so the SCTP association already exists and no SDP
  // renegotiation is needed.
  const channel = createChannel(pc);
  if (!channel) {
    return;
  }
  mediaPeer.channel = channel;
  channel.binaryType = "arraybuffer";
  channel.bufferedAmountLowThreshold = BUFFERED_LOW_THRESHOLD;
  // The remote side may not have created its end yet when ours opens, so
  // peers exchange a hello/ack before either sends requests.
  const sayHello = () => sendControl(mediaPeer, { t: "hello" });
  channel.onopen = sayHello;
  channel.onmessage = (event: MessageEvent) =>
    handleMessage(ctx, mediaPeer, event);
  channel.onclose = () => {
    closePeer(ctx, mediaPeer, new Error("Media channel closed."));
  };
  if (channel.readyState === "open") {
    sayHello();
  }
}

function attachPeer(ctx: MediaContext, peerId: string, peer: SimplePeerLike) {
  const mediaPeer: MediaPeer = {
    peerId,
    peer,
    channel: null,
    ready: false,
    closed: false,
    readyWaiters: new Set(),
    incoming: new Map(),
    outgoing: new Map(),
    queue: [],
    activeOutgoing: 0,
    onConnect: () => openChannel(ctx, mediaPeer),
    onClose: () => closePeer(ctx, mediaPeer, new Error("Peer disconnected.")),
  };
  ctx.peers.set(peerId, mediaPeer);
  peer.on("close", mediaPeer.onClose);
  if (peer.connected) {
    openChannel(ctx, mediaPeer);
  } else {
    peer.on("connect", mediaPeer.onConnect);
  }
}

export function syncPeers(ctx: MediaContext) {
  if (ctx.destroyed) {
    return;
  }
  const current = getWebrtcPeers(ctx.options.provider);
  for (const mediaPeer of Array.from(ctx.peers.values())) {
    if (current.get(mediaPeer.peerId) !== mediaPeer.peer) {
      closePeer(ctx, mediaPeer, new Error("Peer disconnected."));
    }
  }
  for (const [peerId, peer] of current) {
    if (!ctx.peers.has(peerId) && !peer.destroyed) {
      attachPeer(ctx, peerId, peer);
    }
  }
}
