import { send, sendControl } from "./collaboration-media-peer";
import {
  BUFFERED_HIGH_THRESHOLD,
  CHUNK_SIZE,
  HEADER_SIZE,
  MAX_OUTGOING_TRANSFERS,
  type MediaContext,
  type MediaPeer,
  type OutgoingTransfer,
  READ_SIZE,
} from "./collaboration-media-types";

function waitForBufferedAmount(channel: RTCDataChannel) {
  return new Promise<void>((resolve) => {
    if (
      channel.readyState !== "open" ||
      channel.bufferedAmount <= BUFFERED_HIGH_THRESHOLD
    ) {
      resolve();
      return;
    }
    const done = () => {
      channel.removeEventListener("bufferedamountlow", done);
      channel.removeEventListener("close", done);
      resolve();
    };
    channel.addEventListener("bufferedamountlow", done);
    channel.addEventListener("close", done);
  });
}

// Resolves the requested media, or reports the failure to the peer and
// returns undefined.
async function resolveForPeer(
  ctx: MediaContext,
  mediaPeer: MediaPeer,
  transfer: OutgoingTransfer,
): Promise<Blob | null | undefined> {
  try {
    return ctx.options.resolveMedia
      ? await ctx.options.resolveMedia(transfer.id)
      : null;
  } catch (error) {
    sendControl(mediaPeer, {
      t: "err",
      req: transfer.req,
      message: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

function frameChunk(req: number, payload: Uint8Array) {
  const frame = new Uint8Array(HEADER_SIZE + payload.byteLength);
  new DataView(frame.buffer).setUint32(0, req);
  frame.set(payload, HEADER_SIZE);
  return frame.buffer;
}

// Sends one read buffer as framed chunks. Returns false once the transfer
// should stop.
async function sendBuffer(
  mediaPeer: MediaPeer,
  transfer: OutgoingTransfer,
  buffer: Uint8Array,
) {
  for (let start = 0; start < buffer.byteLength; start += CHUNK_SIZE) {
    const channel = mediaPeer.channel;
    if (transfer.canceled || !channel) {
      return false;
    }
    await waitForBufferedAmount(channel);
    if (transfer.canceled) {
      return false;
    }
    const payload = buffer.subarray(start, start + CHUNK_SIZE);
    if (!send(mediaPeer, frameChunk(transfer.req, payload))) {
      return false;
    }
  }
  return true;
}

async function sendBlob(
  mediaPeer: MediaPeer,
  transfer: OutgoingTransfer,
  blob: Blob,
) {
  for (let offset = 0; offset < blob.size; offset += READ_SIZE) {
    const buffer = new Uint8Array(
      await blob.slice(offset, offset + READ_SIZE).arrayBuffer(),
    );
    if (!(await sendBuffer(mediaPeer, transfer, buffer))) {
      return false;
    }
  }
  return true;
}

async function serveTransfer(
  ctx: MediaContext,
  mediaPeer: MediaPeer,
  transfer: OutgoingTransfer,
) {
  const { req } = transfer;
  const blob = await resolveForPeer(ctx, mediaPeer, transfer);
  if (blob === undefined || transfer.canceled) {
    return;
  }
  const where = { peerId: mediaPeer.peerId, mediaId: transfer.id };
  if (!blob) {
    ctx.log("collaboration:media:serve:miss", where);
    sendControl(mediaPeer, { t: "miss", req });
    return;
  }
  ctx.log("collaboration:media:serve:start", { ...where, size: blob.size });
  const meta = { t: "meta", req, size: blob.size, type: blob.type } as const;
  if (!sendControl(mediaPeer, meta)) {
    return;
  }
  if (!(await sendBlob(mediaPeer, transfer, blob))) {
    return;
  }
  sendControl(mediaPeer, { t: "end", req });
  ctx.log("collaboration:media:serve:end", where);
}

function canStartOutgoing(mediaPeer: MediaPeer) {
  return (
    !mediaPeer.closed &&
    mediaPeer.activeOutgoing < MAX_OUTGOING_TRANSFERS &&
    mediaPeer.queue.length > 0
  );
}

export function pumpOutgoing(ctx: MediaContext, mediaPeer: MediaPeer) {
  while (canStartOutgoing(mediaPeer)) {
    const transfer = mediaPeer.queue.shift() as OutgoingTransfer;
    mediaPeer.activeOutgoing += 1;
    void serveTransfer(ctx, mediaPeer, transfer)
      .catch(() => {
        sendControl(mediaPeer, {
          t: "err",
          req: transfer.req,
          message: "Failed to send media.",
        });
      })
      .finally(() => {
        mediaPeer.activeOutgoing -= 1;
        mediaPeer.outgoing.delete(transfer.req);
        pumpOutgoing(ctx, mediaPeer);
      });
  }
}
