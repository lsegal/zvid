import { useEffect } from "react";
import { secondsToQuarters } from "../app/timeline-math.ts";
import type { SourceTrack } from "../app/types.ts";
import { recordingEndStepQ } from "../recording/live-take-store.ts";
import { setMidiPassActive } from "../recording/record-source.ts";
import {
  playbackEndsRecording,
  type RecordPhase,
} from "../recording/record-transport.ts";
import type { ActivePass } from "./useRecording-pass.ts";

// How often the growing clips redraw, in milliseconds. Only the clips
// themselves follow this tick, through the pass's LiveTakeStore.
const LIVE_TICK_MS = 200;

export type RecordingPassEffectsInputs = {
  phase: RecordPhase;
  isPlaying: boolean;
  bpm: number;
  barQuarters: number;
  sourceTracks: SourceTrack[];
  passRef: { current: ActivePass | null };
  setRecordingEndQ: (endQ: number) => void;
  stopRecording: () => Promise<void>;
};

// Clips grow while their tracks record, without re-rendering the app; the
// timeline makes room a bar at a time.
function useLiveTakeTick({
  phase,
  bpm,
  barQuarters,
  passRef,
  setRecordingEndQ,
}: Pick<
  RecordingPassEffectsInputs,
  "phase" | "bpm" | "barQuarters" | "passRef" | "setRecordingEndQ"
>) {
  useEffect(() => {
    if (phase !== "recording") return;
    const tick = () => {
      const pass = passRef.current;
      if (!pass) return;
      const elapsed = pass.session.elapsedSeconds();
      pass.store.advance(elapsed);
      const endQ = recordingEndStepQ(
        pass.startQ,
        secondsToQuarters(elapsed, bpm),
        barQuarters,
      );
      if (endQ !== pass.endQ) {
        pass.endQ = endQ;
        setRecordingEndQ(endQ);
      }
    };
    tick();
    const timer = window.setInterval(tick, LIVE_TICK_MS);
    return () => window.clearInterval(timer);
  }, [barQuarters, bpm, passRef, phase, setRecordingEndQ]);
}

// Advances the live clips of the running pass, and ends the pass when
// playback stops, its tracks are deleted, or the editor closes.
export function useRecordingPassEffects({
  phase,
  isPlaying,
  bpm,
  barQuarters,
  sourceTracks,
  passRef,
  setRecordingEndQ,
  stopRecording,
}: RecordingPassEffectsInputs) {
  useLiveTakeTick({ phase, bpm, barQuarters, passRef, setRecordingEndQ });

  // Stopping playback ends the recording too.
  useEffect(() => {
    if (playbackEndsRecording(phase, isPlaying)) {
      void stopRecording();
    }
  }, [isPlaying, phase, stopRecording]);

  // Deleting every track the pass records into ends it, as nothing is left
  // to record into; their takes are reported as deleted when it saves.
  useEffect(() => {
    const pass = passRef.current;
    if (phase !== "recording" || !pass) return;
    const remaining = new Set(sourceTracks.map((track) => track.id));
    if (!pass.trackIds.some((trackId) => remaining.has(trackId))) {
      void stopRecording();
    }
  }, [passRef, phase, sourceTracks, stopRecording]);

  // Leaving the editor mid-pass releases the devices.
  useEffect(
    () => () => {
      const pass = passRef.current;
      passRef.current = null;
      if (!pass) return;
      void pass.session.stop();
      for (const monitor of pass.monitors) monitor.dispose();
      setMidiPassActive(false);
    },
    [passRef],
  );
}
