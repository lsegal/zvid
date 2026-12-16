import {
  armStallTimer,
  cancelIncoming,
  finishIncoming,
  markReady,
  sendControl,
} from "./collaboration-media-peer";
import { pumpOutgoing } from "./collaboration-media-serve";
import {
  type ControlMessage,
  HEADER_SIZE,
  type MediaContext,
  type MediaPeer,
} from "./collaboration-media-types";

type MessageOf<K extends ControlMessage["t"]> = Extract<
  ControlMessage,
  { t: K }
>;

function isValidWant(mediaPeer: MediaPeer, message: MessageOf<"want">) {
  return (
    typeof message.req === "number" &&
    typeof message.id === "string" &&
    !mediaPeer.outgoing.has(message.req)
  );
}

function handleWant(
  ctx: MediaContext,
  mediaPeer: MediaPeer,
  message: MessageOf<"want">,
) {
  if (!isValidWant(mediaPeer, message)) {
    return;
  }
  const transfer = { req: message.req, id: message.id, canceled: false };
  mediaPeer.outgoing.set(transfer.req, transfer);
  mediaPeer.queue.push(transfer);
  pumpOutgoing(ctx, mediaPeer);
}

function handleCancel(mediaPeer: MediaPeer, message: MessageOf<"cancel">) {
  const transfer = mediaPeer.outgoing.get(message.req);
  if (!transfer) {
    return;
  }
  transfer.canceled = true;
  mediaPeer.outgoing.delete(message.req);
  const queued = mediaPeer.queue.indexOf(transfer);
  if (queued >= 0) {
    mediaPeer.queue.splice(queued, 1);
  }
}

function isValidSize(size: unknown) {
  return typeof size === "number" && Number.isSafeInteger(size) && size >= 0;
}

function handleMeta(mediaPeer: MediaPeer, message: MessageOf<"meta">) {
  const transfer = mediaPeer.incoming.get(message.req);
  if (!transfer) {
    return;
  }
  if (!isValidSize(message.size)) {
    cancelIncoming(
      mediaPeer,
      message.req,
      transfer,
      new Error("Invalid media metadata."),
    );
    return;
  }
  transfer.hasMeta = true;
  transfer.size = message.size;
  transfer.type = typeof message.type === "string" ? message.type : "";
  transfer.onProgress?.(0, transfer.size);
  armStallTimer(mediaPeer, message.req, transfer);
}

function handleEnd(mediaPeer: MediaPeer, message: MessageOf<"end">) {
  const transfer = finishIncoming(mediaPeer, message.req);
  if (!transfer) {
    return;
  }
  if (!transfer.hasMeta || transfer.received !== transfer.size) {
    transfer.reject(
      new Error(
        `Media transfer size mismatch: received ${transfer.received} of ${transfer.size} bytes.`,
      ),
    );
    return;
  }
  transfer.resolve(new Blob(transfer.chunks, { type: transfer.type }));
}

function errorText(message: MessageOf<"err">) {
  return typeof message.message === "string" && message.message
    ? message.message
    : "Peer failed to send media.";
}

export function handleControlMessage(
  ctx: MediaContext,
  mediaPeer: MediaPeer,
  message: ControlMessage,
) {
  switch (message.t) {
    case "hello":
      if (!message.ack) {
        sendControl(mediaPeer, { t: "hello", ack: true });
      }
      markReady(ctx, mediaPeer);
      return;
    case "want":
      handleWant(ctx, mediaPeer, message);
      return;
    case "cancel":
      handleCancel(mediaPeer, message);
      return;
    case "meta":
      handleMeta(mediaPeer, message);
      return;
    case "miss":
      finishIncoming(mediaPeer, message.req)?.resolve(null);
      return;
    case "end":
      handleEnd(mediaPeer, message);
      return;
    case "err":
      finishIncoming(mediaPeer, message.req)?.reject(
        new Error(errorText(message)),
      );
      return;
  }
}

export function handleDataMessage(mediaPeer: MediaPeer, data: ArrayBuffer) {
  if (data.byteLength < HEADER_SIZE) {
    return;
  }
  const req = new DataView(data).getUint32(0);
  const transfer = mediaPeer.incoming.get(req);
  if (!transfer?.hasMeta) {
    return;
  }
  const payloadSize = data.byteLength - HEADER_SIZE;
  if (transfer.received + payloadSize > transfer.size) {
    cancelIncoming(
      mediaPeer,
      req,
      transfer,
      new Error("Media transfer exceeded announced size."),
    );
    return;
  }
  transfer.chunks.push(data.slice(HEADER_SIZE));
  transfer.received += payloadSize;
  transfer.onProgress?.(transfer.received, transfer.size);
  armStallTimer(mediaPeer, req, transfer);
}
