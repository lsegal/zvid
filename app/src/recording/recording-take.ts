// One track's take within a recording pass: its recorder, the data it has
// captured and whether it has stopped (see recording-session.ts).

import type { AvailableInputs, RecordInputs } from "./record-inputs.ts";
import { pickRecorderMimeType } from "./recording-media.ts";

// The parts of MediaRecorder a recording uses, so tests can stand one in.
export type MediaRecorderLike = {
  readonly state: "inactive" | "recording" | "paused";
  readonly mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
  start(timeslice?: number): void;
  stop(): void;
};

export type RecordingDeps = {
  enumerateDevices: () => Promise<
    (Pick<MediaDeviceInfo, "deviceId" | "kind"> &
      Partial<Pick<MediaDeviceInfo, "groupId" | "label">>)[]
  >;
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  // Hands back a stream `getUserMedia` opened; stops its tracks when unset.
  releaseStream?: (stream: MediaStream) => void;
  isTypeSupported: (mimeType: string) => boolean;
  createRecorder: (
    stream: MediaStream,
    options: { mimeType?: string },
  ) => MediaRecorderLike;
  // Undefined `available` when the device list couldn't be read.
  resolveInputs: (trackId: string, available?: AvailableInputs) => RecordInputs;
  now: () => number;
};

export type RecordingTake = {
  trackId: string;
  stream: MediaStream;
  hasVideo: boolean;
  hasAudio: boolean;
  // When this track stopped early, in seconds after the pass started.
  endedAtSeconds?: number;
};

export type FinishedTake = {
  trackId: string;
  blob: Blob;
  mimeType: string;
  hasVideo: boolean;
  hasAudio: boolean;
  durationSeconds: number;
};

export type TakeState = RecordingTake & {
  recorder: MediaRecorderLike;
  chunks: Blob[];
  stopped: Promise<void>;
  markStopped: () => void;
  stopRequested: boolean;
};

// Readies a recorder on `stream` for `trackId`, without starting it.
export function createTake(
  trackId: string,
  stream: MediaStream,
  deps: RecordingDeps,
): TakeState {
  const hasVideo = stream.getVideoTracks().length > 0;
  const hasAudio = stream.getAudioTracks().length > 0;
  const mimeType = pickRecorderMimeType(
    hasVideo,
    hasAudio,
    deps.isTypeSupported,
  );
  const recorder = deps.createRecorder(stream, mimeType ? { mimeType } : {});
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data);
  };
  let markStopped = () => {};
  const stopped = new Promise<void>((resolve) => {
    markStopped = resolve;
  });
  recorder.onstop = () => markStopped();
  return {
    trackId,
    stream,
    hasVideo,
    hasAudio,
    recorder,
    chunks,
    stopped,
    markStopped,
    stopRequested: false,
  };
}

// What `take` recorded, ending at `endedAt` seconds unless it ended early;
// nothing when it captured nothing.
export function finishTake(take: TakeState, endedAt: number): FinishedTake[] {
  if (!take.chunks.length) return [];
  const mimeType =
    take.recorder.mimeType || take.chunks[0]?.type || "video/webm";
  return [
    {
      trackId: take.trackId,
      blob: new Blob(take.chunks, { type: mimeType }),
      mimeType,
      hasVideo: take.hasVideo,
      hasAudio: take.hasAudio,
      durationSeconds: take.endedAtSeconds ?? endedAt,
    },
  ];
}

// Stops `take`'s recorder once; its last data arrives before `onstop`.
export function stopRecorder(take: TakeState) {
  if (take.stopRequested) return;
  take.stopRequested = true;
  if (take.recorder.state === "inactive") {
    // It never started, so nothing more will arrive.
    take.markStopped();
    return;
  }
  try {
    take.recorder.stop();
  } catch {
    take.markStopped();
  }
}

export function releaseStream(deps: RecordingDeps, stream: MediaStream) {
  if (deps.releaseStream) {
    deps.releaseStream(stream);
    return;
  }
  for (const track of stream.getTracks()) {
    track.stop();
  }
}
