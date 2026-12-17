// One recording pass: a MediaRecorder per armed source track, all started
// at the same moment, each on its track's camera and microphone. A track
// whose device fails or goes away stops on its own, keeping what it
// recorded; the others carry on.
import { withBrowserDefaults } from "./record-inputs.ts";
import {
  availableInputs,
  describeError,
  getRecordMediaConstraints,
} from "./recording-media.ts";
import {
  createTake,
  type FinishedTake,
  finishTake,
  type MediaRecorderLike,
  type RecordingDeps,
  type RecordingTake,
  releaseStream,
  stopRecorder,
  type TakeState,
} from "./recording-take.ts";
import { sharedMediaStreams } from "./shared-media-streams.ts";

export {
  availableInputs,
  getRecordMediaConstraints,
  pickRecorderMimeType,
  recordingExtension,
} from "./recording-media.ts";
export type {
  FinishedTake,
  MediaRecorderLike,
  RecordingDeps,
  RecordingTake,
} from "./recording-take.ts";

// How often recorders hand over what they captured, in milliseconds.
const RECORDER_TIMESLICE_MS = 1000;

export type RecordingFailure = { trackId: string; message: string };

type DeviceList = Awaited<ReturnType<RecordingDeps["enumerateDevices"]>>;

type OpenedStream = { trackId: string; stream: MediaStream };

// The attached devices, and the inputs they offer; without a device list,
// saved devices are tried as they are.
async function readDevices(deps: RecordingDeps) {
  try {
    const devices = await deps.enumerateDevices();
    return { devices, available: availableInputs(devices) };
  } catch {
    return { devices: [] as DeviceList, available: undefined };
  }
}

// Opens the inputs of every track in `trackIds`. Tracks whose inputs are
// both None go in `skipped`; tracks whose devices can't be opened go in
// `failures`.
async function openStreams(
  trackIds: readonly string[],
  deps: RecordingDeps,
  failures: RecordingFailure[],
) {
  const { devices, available } = await readDevices(deps);
  const skipped: string[] = [];
  const openStream = async (trackId: string) => {
    // The browser's default opens on the device it names, as the
    // preview does, rather than leaving the choice to getUserMedia.
    const constraints = getRecordMediaConstraints(
      withBrowserDefaults(deps.resolveInputs(trackId, available), devices),
    );
    if (!constraints) {
      skipped.push(trackId);
      return null;
    }
    try {
      const stream = await deps.getUserMedia(constraints);
      return { trackId, stream };
    } catch (error) {
      failures.push({ trackId, message: describeError(error) });
      return null;
    }
  };
  const opened = await Promise.all(trackIds.map(openStream));
  return {
    opened: opened.filter((entry): entry is OpenedStream => entry !== null),
    skipped,
  };
}

// Readies a recorder on each opened stream, releasing the streams whose
// recorder can't be made and listing them in `failures`.
function createTakes(
  opened: readonly OpenedStream[],
  deps: RecordingDeps,
  failures: RecordingFailure[],
) {
  const takes: TakeState[] = [];
  for (const { trackId, stream } of opened) {
    try {
      takes.push(createTake(trackId, stream, deps));
    } catch (error) {
      releaseStream(deps, stream);
      failures.push({ trackId, message: describeError(error) });
    }
  }
  return takes;
}

export type RecordingSessionCallbacks = {
  // A track stopped early: its device went away or its recorder failed.
  onTrackEnded?: (trackId: string, message: string) => void;
};

export class RecordingSession {
  private readonly takes: TakeState[];
  private readonly deps: RecordingDeps;
  private readonly callbacks: RecordingSessionCallbacks;
  private startedAt = 0;
  private finished = false;

  private constructor(
    takes: TakeState[],
    deps: RecordingDeps,
    callbacks: RecordingSessionCallbacks,
  ) {
    this.takes = takes;
    this.deps = deps;
    this.callbacks = callbacks;
  }

  /**
   * Opens the inputs of every track in `trackIds` and readies a recorder on
   * each, without starting them. Tracks whose inputs are both None are
   * skipped; tracks whose devices can't be opened are listed in `failures`.
   */
  static async open(
    trackIds: readonly string[],
    deps: RecordingDeps,
    callbacks: RecordingSessionCallbacks = {},
  ) {
    const failures: RecordingFailure[] = [];
    const { opened, skipped } = await openStreams(trackIds, deps, failures);
    const takes = createTakes(opened, deps, failures);

    const session = new RecordingSession(takes, deps, callbacks);
    for (const take of takes) {
      session.watch(take);
    }
    return { session, failures, skipped };
  }

  /** The tracks being recorded, with their live streams. */
  getTakes(): readonly RecordingTake[] {
    return this.takes;
  }

  get isEmpty() {
    return this.takes.length === 0;
  }

  /** Starts every recorder together; returns when, by `deps.now()`. */
  start() {
    this.startedAt = this.deps.now();
    for (const take of this.takes) {
      try {
        take.recorder.start(RECORDER_TIMESLICE_MS);
      } catch (error) {
        this.endTake(take, describeError(error));
      }
    }
    return this.startedAt;
  }

  /** Seconds since `start()`. */
  elapsedSeconds() {
    return Math.max(0, (this.deps.now() - this.startedAt) / 1000);
  }

  /**
   * Stops every recorder and releases the devices. Resolves with each
   * track's recording; tracks that captured nothing are left out.
   */
  async stop(): Promise<FinishedTake[]> {
    if (this.finished) return [];
    this.finished = true;
    const endedAt = this.elapsedSeconds();
    for (const take of this.takes) {
      stopRecorder(take);
    }
    await Promise.all(this.takes.map((take) => take.stopped));
    for (const take of this.takes) {
      releaseStream(this.deps, take.stream);
    }
    return this.takes.flatMap((take) => finishTake(take, endedAt));
  }

  private watch(take: TakeState) {
    take.recorder.onerror = (event) => {
      const error =
        event && typeof event === "object" && "error" in event
          ? (event as { error: unknown }).error
          : event;
      this.endTake(take, describeError(error));
    };
    for (const track of take.stream.getTracks()) {
      track.addEventListener("ended", () => {
        this.endTake(take, "its camera or microphone was disconnected");
      });
    }
  }

  private endTake(take: TakeState, message: string) {
    if (this.finished || take.endedAtSeconds !== undefined) return;
    take.endedAtSeconds = this.elapsedSeconds();
    stopRecorder(take);
    releaseStream(this.deps, take.stream);
    this.callbacks.onTrackEnded?.(take.trackId, message);
  }
}

/**
 * The browser's MediaRecorder and mediaDevices, for the app. Devices are
 * shared with the device previews, so recording doesn't capture them again.
 */
export function getBrowserRecordingDeps(
  resolveInputs: RecordingDeps["resolveInputs"],
): RecordingDeps | null {
  const mediaDevices = globalThis.navigator?.mediaDevices;
  const Recorder = globalThis.MediaRecorder;
  if (!mediaDevices?.getUserMedia || !Recorder) {
    return null;
  }
  return {
    enumerateDevices: () => mediaDevices.enumerateDevices(),
    getUserMedia: (constraints) => sharedMediaStreams.acquire(constraints),
    releaseStream: (stream) => sharedMediaStreams.release(stream),
    isTypeSupported: (type) => Recorder.isTypeSupported(type),
    createRecorder: (stream, options) =>
      new Recorder(stream, options) as unknown as MediaRecorderLike,
    resolveInputs,
    now: () => performance.now(),
  };
}
