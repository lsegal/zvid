import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useRef,
  useState,
} from "react";
import type { ProjectState } from "../app/types.ts";
import { pluralize } from "../app/util.ts";
import type { ImportNoticeContent } from "../components/ImportNotice";
import type { MediaItem } from "../media";
import { computerKeyboardEntry } from "../midi-input/computer-keyboard.ts";
import { midiInputHub } from "../midi-input/input-hub.ts";
import { MidiTake } from "../recording/midi-take.ts";
import { useArmedTrackIds } from "../recording/record-arm.ts";
import { resolveTrackInputs } from "../recording/record-inputs.ts";
import {
  getRecordSourcePrefs,
  resolveRecordSource,
  setMidiPassActive,
} from "../recording/record-source.ts";
import {
  canPressRecord,
  pressRecord,
  type RecordPhase,
} from "../recording/record-transport.ts";
import {
  getBrowserRecordingDeps,
  type RecordingDeps,
  RecordingSession,
} from "../recording/recording-session.ts";
import { useRecordingPassEffects } from "./useRecording-effects.ts";
import {
  type ActivePass,
  type LiveTake,
  markEnded,
  midiPassBlockedMessage,
  openMediaPass,
  openMidiPass,
  recordingProblems,
  stopPassRecorders,
} from "./useRecording-pass.ts";
import { saveMidiPass, saveRecordingTakes } from "./useRecording-save.ts";

export type {
  LiveMediaTake,
  LiveMidiTake,
  LiveTake,
} from "./useRecording-pass.ts";

export type RecordingInputs = {
  project: ProjectState;
  bpm: number;
  isPlaying: boolean;
  playheadQRef: { current: number };
  startPlayback: (fromQ?: number, options?: { open?: boolean }) => void;
  refuseReadOnlyEdit: () => boolean;
  commitProjectChange: (
    label: string,
    updater: (current: ProjectState) => ProjectState,
  ) => void;
  seedLocalMediaItems: (items: MediaItem[]) => void;
  cacheLocalMediaItems: (items: MediaItem[]) => Promise<void>;
  setSourceTracksCollapsed: (collapsed: boolean) => void;
  setStatus: Dispatch<SetStateAction<string>>;
  // Reports where the clips being recorded end, so the timeline makes room.
  // It moves a bar at a time.
  setRecordingEndQ: (endQ: number) => void;
  // The length of a bar, in quarters.
  barQuarters: number;
  // Stands in for the browser's MediaRecorder and mediaDevices in tests.
  deps?: RecordingDeps | null;
};

// The transport's Record button: recording every armed source track from
// its inputs into clips that grow from the playhead while playback runs.
// Pressing Record again, or stopping playback, ends the pass and saves each
// take into the session's media like an import.
export function useRecording({
  project,
  bpm,
  isPlaying,
  playheadQRef,
  startPlayback,
  refuseReadOnlyEdit,
  commitProjectChange,
  seedLocalMediaItems,
  cacheLocalMediaItems,
  setSourceTracksCollapsed,
  setStatus,
  setRecordingEndQ,
  barQuarters,
  deps,
}: RecordingInputs) {
  const { sourceTracks } = project;
  const mediaItemCount = project.mediaItems.length;
  const armedTrackIds = useArmedTrackIds();
  const [phase, setPhase] = useState<RecordPhase>("idle");
  const [liveTakes, setLiveTakes] = useState<ReadonlyMap<string, LiveTake>>(
    () => new Map(),
  );
  // Reports the takes the last pass couldn't keep, until dismissed.
  const [failureNotice, setFailureNotice] =
    useState<ImportNoticeContent | null>(null);
  // The MIDI pass's take, while keys are to play into it.
  const [midiTake, setMidiTake] = useState<MidiTake | null>(null);
  const passRef = useRef<ActivePass | null>(null);
  const bpmRef = useRef(bpm);
  bpmRef.current = bpm;
  const sourceTracksRef = useRef(sourceTracks);
  sourceTracksRef.current = sourceTracks;

  // The names the armed tracks had when the last pass started, so a track
  // deleted mid-pass is still named in its notices.
  const passTrackNamesRef = useRef<ReadonlyMap<string, string>>(new Map());

  const trackName = useCallback(
    (trackId: string) =>
      sourceTracksRef.current.find((track) => track.id === trackId)?.name ??
      passTrackNamesRef.current.get(trackId) ??
      "Source Track",
    [],
  );

  const stopRecording = useCallback(async () => {
    const pass = passRef.current;
    if (!pass) return;
    passRef.current = null;
    setPhase("saving");
    for (const trackId of pass.trackIds) pass.store.end(trackId);
    setLiveTakes((current) => markEnded(current, () => true));
    try {
      const { midiTake } = pass;
      if (midiTake) {
        saveMidiPass(
          { commitProjectChange, setSourceTracksCollapsed, setStatus },
          { ...pass, midiTake },
        );
        return;
      }
      await saveRecordingTakes(
        {
          trackName,
          sourceTracksRef,
          mediaItemCount,
          commitProjectChange,
          seedLocalMediaItems,
          cacheLocalMediaItems,
          setSourceTracksCollapsed,
          setStatus,
          setFailureNotice,
        },
        pass,
        await stopPassRecorders(pass),
      );
    } finally {
      for (const monitor of pass.monitors) monitor.dispose();
      setMidiTake(null);
      setMidiPassActive(false);
      setLiveTakes(new Map());
      setRecordingEndQ(0);
      setPhase("idle");
    }
  }, [
    cacheLocalMediaItems,
    commitProjectChange,
    mediaItemCount,
    seedLocalMediaItems,
    setRecordingEndQ,
    setSourceTracksCollapsed,
    setStatus,
    trackName,
  ]);

  // Records MIDI on `trackIds`: no camera or microphone is involved, so none
  // is asked for.
  const startMidiPass = useCallback(
    (trackIds: readonly string[]) => {
      const prefs = getRecordSourcePrefs();
      const blocked = midiPassBlockedMessage(prefs);
      if (blocked) {
        setStatus(blocked);
        return;
      }
      if (prefs.midiInput === "keyboard") {
        computerKeyboardEntry.setEnabled(true);
      }
      const startQ = playheadQRef.current;
      const take = new MidiTake({
        startQ,
        input: prefs.midiInput,
        quantize: prefs.quantize,
        playheadQ: () => playheadQRef.current,
        bpm: () => bpmRef.current,
      });
      const opened = openMidiPass(trackIds, take);
      passRef.current = opened.pass;
      setMidiPassActive(true);
      setMidiTake(take);
      setLiveTakes(new Map(opened.takes.map((live) => [live.trackId, live])));
      setPhase("recording");
      setSourceTracksCollapsed(false);
      startPlayback(startQ, { open: true });
      setStatus(`Recording MIDI on ${pluralize(trackIds.length, "track")}.`);
    },
    [playheadQRef, setSourceTracksCollapsed, setStatus, startPlayback],
  );

  // Records the armed tracks with their cameras and microphones.
  const startMediaPass = useCallback(
    async (trackIds: string[], recordingDeps: RecordingDeps) => {
      setPhase("starting");
      const opened = await RecordingSession.open(trackIds, recordingDeps, {
        onTrackEnded: (trackId, message) => {
          setStatus(`Stopped recording ${trackName(trackId)}: ${message}.`);
          passRef.current?.endedReasons.set(trackId, message);
          passRef.current?.store.end(trackId);
          setLiveTakes((current) =>
            markEnded(current, (take) => take.trackId === trackId),
          );
        },
      });
      const { session } = opened;
      const problems = recordingProblems(opened, trackName);
      if (session.isEmpty) {
        setPhase("idle");
        setStatus(problems.join(" ") || "Nothing to record.");
        return;
      }

      const startQ = playheadQRef.current;
      session.start();
      const { pass, takes } = openMediaPass(session, startQ);
      passRef.current = pass;
      setLiveTakes(new Map(takes.map((take) => [take.trackId, take])));
      setPhase("recording");
      setSourceTracksCollapsed(false);
      // Playback starts at the playhead, or keeps playing from where it is,
      // and runs until stopped.
      startPlayback(startQ, { open: true });
      setStatus(
        [
          `Recording ${pluralize(session.getTakes().length, "track")}.`,
          ...problems,
        ].join(" "),
      );
    },
    [
      playheadQRef,
      setSourceTracksCollapsed,
      setStatus,
      startPlayback,
      trackName,
    ],
  );

  const startRecording = useCallback(async () => {
    if (phase !== "idle" || refuseReadOnlyEdit()) return;
    const trackIds = sourceTracksRef.current
      .map((track) => track.id)
      .filter((id) => armedTrackIds.has(id));
    if (!trackIds.length) return;
    passTrackNamesRef.current = new Map(
      sourceTracksRef.current
        .filter((track) => trackIds.includes(track.id))
        .map((track) => [track.id, track.name]),
    );
    if (
      resolveRecordSource(
        getRecordSourcePrefs(),
        midiInputHub.getState().enabled,
      ) === "midi"
    ) {
      startMidiPass(trackIds);
      return;
    }
    const recordingDeps =
      deps === undefined
        ? getBrowserRecordingDeps((trackId, available) =>
            resolveTrackInputs(trackId, available),
          )
        : deps;
    if (!recordingDeps) {
      setStatus("This browser can't record from cameras or microphones.");
      return;
    }
    await startMediaPass(trackIds, recordingDeps);
  }, [
    armedTrackIds,
    deps,
    phase,
    refuseReadOnlyEdit,
    setStatus,
    startMediaPass,
    startMidiPass,
  ]);

  useRecordingPassEffects({
    phase,
    isPlaying,
    bpm,
    barQuarters,
    sourceTracks,
    passRef,
    setRecordingEndQ,
    stopRecording,
  });

  const toggleRecording = useCallback(() => {
    const press = pressRecord(phase, armedTrackIds.size, isPlaying);
    if (press.action === "stop") {
      void stopRecording();
    } else if (press.action === "start") {
      void startRecording();
    }
  }, [armedTrackIds, isPlaying, phase, startRecording, stopRecording]);

  return {
    armedAuditionSession: project,
    armedTrackIds,
    canRecord: canPressRecord(phase, armedTrackIds.size),
    dismissFailureNotice: () => setFailureNotice(null),
    failureNotice,
    isRecording: phase === "recording",
    isStartingRecording: phase === "starting",
    // From Record until the pass's takes are saved.
    isPassOpen: phase !== "idle",
    liveTakes,
    midiTake,
    toggleRecording,
  };
}

export type Recording = ReturnType<typeof useRecording>;
