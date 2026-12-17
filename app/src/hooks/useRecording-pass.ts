import { midiInputHub } from "../midi-input/input-hub.ts";
import { LiveTakeMonitor } from "../recording/live-take-monitor.ts";
import { LiveTakeStore } from "../recording/live-take-store.ts";
import type { MidiTake } from "../recording/midi-take.ts";
import type { getRecordSourcePrefs } from "../recording/record-source.ts";
import type {
  RecordingFailure,
  RecordingSession,
} from "../recording/recording-session.ts";
import type { RecordedPass } from "../recording/save-recorded-takes.ts";

// A track's clip while it records: where it starts, where to read how long
// it is so far, and what it has captured.
export type LiveMediaTake = {
  trackId: string;
  startQ: number;
  store: LiveTakeStore;
  midi?: undefined;
  hasVideo: boolean;
  hasAudio: boolean;
  monitor: LiveTakeMonitor;
  // Set once the track stopped early or the pass is being saved.
  ended: boolean;
};

// A track's MIDI clip while it records; the pass's tracks share one `midi`.
export type LiveMidiTake = Omit<
  LiveMediaTake,
  "midi" | "hasVideo" | "hasAudio" | "monitor"
> & { midi: MidiTake };

export type LiveTake = LiveMediaTake | LiveMidiTake;

export type ActivePass = RecordedPass & {
  session: Pick<RecordingSession, "elapsedSeconds" | "stop">;
  // The take a MIDI pass records, which saves no media.
  midiTake?: MidiTake;
  store: LiveTakeStore;
  // The last end reported to `setRecordingEndQ`.
  endQ: number;
  monitors: LiveTakeMonitor[];
  endedReasons: Map<string, string>;
};

export function markEnded(
  takes: ReadonlyMap<string, LiveTake>,
  matches: (take: LiveTake) => boolean,
) {
  const next = new Map(takes);
  for (const [trackId, take] of takes) {
    if (!take.ended && matches(take)) {
      next.set(trackId, { ...take, ended: true });
    }
  }
  return next;
}

// Why a MIDI pass can't start, if the device input it records from is out
// of reach.
export function midiPassBlockedMessage(
  prefs: ReturnType<typeof getRecordSourcePrefs>,
) {
  const { access } = midiInputHub.getState();
  if (prefs.midiInput !== "device") {
    return null;
  }
  if (access === "denied") {
    return "Can't record MIDI: permission to use MIDI devices was denied.";
  }
  if (access === "unavailable") {
    return "Can't record MIDI: this browser has no access to MIDI devices.";
  }
  return null;
}

// A MIDI pass recording `take` on `trackIds`, with each track's live take.
export function openMidiPass(
  trackIds: readonly string[],
  take: MidiTake,
): { pass: ActivePass; takes: LiveTake[] } {
  const store = new LiveTakeStore(trackIds);
  return {
    pass: {
      session: take,
      midiTake: take,
      trackIds,
      startQ: take.clipStartQ,
      startedAt: new Date(),
      store,
      endQ: 0,
      endedReasons: new Map(),
      monitors: [],
    },
    takes: trackIds.map((trackId) => ({
      trackId,
      startQ: take.clipStartQ,
      store,
      midi: take,
      ended: false,
    })),
  };
}

// A started recording session's pass from `startQ`, with each take's clip.
export function openMediaPass(
  session: RecordingSession,
  startQ: number,
): { pass: ActivePass; takes: LiveMediaTake[] } {
  const store = new LiveTakeStore(
    session.getTakes().map((take) => take.trackId),
  );
  const takes = session.getTakes().map<LiveMediaTake>((take) => ({
    trackId: take.trackId,
    startQ,
    store,
    hasVideo: take.hasVideo,
    hasAudio: take.hasAudio,
    monitor: new LiveTakeMonitor(take.stream, () => session.elapsedSeconds()),
    ended: false,
  }));
  return {
    pass: {
      session,
      trackIds: takes.map((take) => take.trackId),
      startQ,
      startedAt: new Date(),
      store,
      endQ: 0,
      endedReasons: new Map(),
      monitors: takes.map((take) => take.monitor),
    },
    takes,
  };
}

// What kept tracks from recording, one sentence each.
export function recordingProblems(
  opened: { failures: readonly RecordingFailure[]; skipped: readonly string[] },
  trackName: (trackId: string) => string,
) {
  return [
    ...opened.failures.map(
      ({ trackId, message }) =>
        `Couldn't record ${trackName(trackId)}: ${message}.`,
    ),
    ...opened.skipped.map(
      (trackId) =>
        `${trackName(trackId)} has no camera or microphone selected.`,
    ),
  ];
}

// Stops the pass's recorders; when that fails, every track that hadn't
// ended yet is reported with the error.
export async function stopPassRecorders(pass: ActivePass) {
  try {
    return await pass.session.stop();
  } catch (error) {
    console.warn("[zvid] Stopping the recorders failed.", error);
    const message = error instanceof Error ? error.message : String(error);
    for (const trackId of pass.trackIds) {
      if (!pass.endedReasons.has(trackId)) {
        pass.endedReasons.set(trackId, message);
      }
    }
    return [];
  }
}
