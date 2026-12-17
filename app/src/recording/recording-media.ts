// The devices and recording formats a recording pass uses (see
// recording-session.ts).

import type { AvailableInputs, RecordInputs } from "./record-inputs.ts";

// The attached cameras and microphones, by device ID.
export function availableInputs(
  devices: readonly Pick<MediaDeviceInfo, "deviceId" | "kind">[],
): AvailableInputs {
  const ids = (kind: MediaDeviceKind) =>
    devices
      .filter((device) => device.kind === kind)
      .map((device) => device.deviceId);
  return { video: ids("videoinput"), audio: ids("audioinput") };
}

/** The `getUserMedia` constraints for `inputs`; null when both are None. */
export function getRecordMediaConstraints(
  inputs: RecordInputs,
): MediaStreamConstraints | null {
  if (inputs.video === null && inputs.audio === null) {
    return null;
  }
  const constraint = (input: string | null | undefined) =>
    input === null ? false : input ? { deviceId: { exact: input } } : true;
  return { video: constraint(inputs.video), audio: constraint(inputs.audio) };
}

const VIDEO_MIME_TYPES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
  "video/mp4",
];
const VIDEO_ONLY_MIME_TYPES = [
  "video/webm;codecs=vp9",
  "video/webm;codecs=vp8",
  "video/webm",
  "video/mp4",
];
const AUDIO_MIME_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
];

/** The first recording format the browser supports for these tracks. */
export function pickRecorderMimeType(
  hasVideo: boolean,
  hasAudio: boolean,
  isTypeSupported: (mimeType: string) => boolean,
): string | undefined {
  const candidates = hasVideo
    ? hasAudio
      ? VIDEO_MIME_TYPES
      : VIDEO_ONLY_MIME_TYPES
    : AUDIO_MIME_TYPES;
  return candidates.find((type) => {
    try {
      return isTypeSupported(type);
    } catch {
      return false;
    }
  });
}

/** The file extension for a recorder's MIME type. */
export function recordingExtension(mimeType: string) {
  if (/mp4/i.test(mimeType))
    return mimeType.startsWith("audio") ? "m4a" : "mp4";
  if (/ogg/i.test(mimeType)) return "ogg";
  return "webm";
}

// Why a track could not record, for the message that says so.
export function describeError(error: unknown) {
  if (error && typeof error === "object" && "name" in error) {
    const name = String((error as { name: unknown }).name);
    if (name === "NotAllowedError" || name === "SecurityError") {
      return "access to the camera or microphone was denied";
    }
    if (name === "NotFoundError" || name === "OverconstrainedError") {
      return "its camera or microphone isn't connected";
    }
    if (name === "NotReadableError") {
      return "its camera or microphone is in use by another app";
    }
  }
  return error instanceof Error ? error.message : String(error);
}
