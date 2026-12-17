import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { AuditionVoice } from "../../midi-audition.ts";
import type { ExpressionSample, MidiNote } from "../../midi-clip.ts";
import type { MidiInputHub } from "../../midi-input/input-hub.ts";
import { mpeInputFor } from "../../midi-input/mpe.ts";
import {
  type CaptureClip,
  captureNote,
  type HeldNote,
  pressNote,
} from "../../midi-input/note-capture.ts";
import type { FxModulationClock } from "../fx/modulation-clock";
import {
  createCaptureListener,
  type PressedKey,
} from "./midi-capture-listener.ts";

const NOT_HELD: readonly HeldNote[] = [];
const NOT_PLAYED: ReadonlySet<number> = new Set();

// Plays the piano roll from MIDI keys while `enabled`: every key auditions
// its pitch at its velocity, and while the transport plays inside `clip` it also writes a
// note, handed to `onCapture` when the key comes up. The transport stopping
// or the playhead jumping back ends the held notes where the playhead was,
// and so does the device going away, MIDI turning off or the roll closing.
// The hub decides which ports play. Returns the notes held so far, the pitches
// of the keys down whether or not the transport plays, the hub's state,
// `playKey` and `releaseKey` for playing keys from elsewhere, and `finishHeld`
// for ending the held notes at a given quarter. A
// device playing MPE (see midi-input/mpe.ts) shapes each key's audition and
// note by its own channel, and holds the audition until the key comes up, the
// device goes away, MIDI turns off or the roll closes. Once a device is shown
// to play MPE, so do the keys it has down.
export function useMidiNoteCapture({
  enabled,
  hub,
  clip,
  clock,
  onAudition,
  onCapture,
}: {
  enabled: boolean;
  hub: MidiInputHub;
  clip: CaptureClip;
  clock: Pick<FxModulationClock, "signal" | "isPlaying"> | null;
  onAudition: (
    pitch: number,
    velocity: number,
    expression: ExpressionSample | undefined,
    hold: boolean,
  ) => AuditionVoice | undefined;
  onCapture: (note: MidiNote) => void;
}) {
  const [heldNotes, setHeldNotes] = useState(NOT_HELD);
  const [playedPitches, setPlayedPitches] = useState(NOT_PLAYED);
  const midi = useSyncExternalStore(hub.subscribe, hub.getState);
  const latest = useRef({ clip, clock, onAudition, onCapture });
  latest.current = { clip, clock, onAudition, onCapture };
  const signal = clock?.signal;
  const isPlaying = Boolean(clock?.isPlaying);
  const held = useRef(new Map<string, HeldNote>());
  const pressed = useRef(new Map<string, PressedKey>());
  // What each key played through `playKey` is sounding.
  const playedKeys = useRef(
    new Map<string, { pitch: number; voice: AuditionVoice | undefined }>(),
  );
  // Where the playhead last was, which is where held notes end if it jumps.
  const lastQ = useRef(signal?.get() ?? 0);
  const syncPlayedPitches = useCallback(() => {
    setPlayedPitches(
      new Set(
        [...pressed.current.values(), ...playedKeys.current.values()].map(
          (key) => key.pitch,
        ),
      ),
    );
  }, []);

  const finish = useCallback(
    (key: string, playheadQ: number) => {
      const note = held.current.get(key);
      const press = pressed.current.get(key);
      if (note) {
        held.current.delete(key);
        setHeldNotes([...held.current.values()]);
        const keepExpression =
          press && mpeInputFor(hub, press.inputId).isActive();
        latest.current.onCapture(
          captureNote(
            latest.current.clip,
            note,
            playheadQ,
            keepExpression ? press.recorder : undefined,
          ),
        );
      }
    },
    [hub],
  );
  const finishAll = useCallback(
    (playheadQ: number) => {
      for (const key of [...held.current.keys()]) {
        finish(key, playheadQ);
      }
    },
    [finish],
  );
  const holdNote = useCallback(
    (heldKey: string, pitch: number, velocity: number, playheadQ: number) => {
      const { clip, clock } = latest.current;
      if (clock?.isPlaying) {
        const note = pressNote(clip, pitch, velocity, playheadQ);
        if (note) {
          held.current.set(heldKey, note);
          setHeldNotes([...held.current.values()]);
        }
      }
    },
    [],
  );
  // Each key has its own `heldKey`, so a press ends its last note, if any.
  const playKey = useCallback(
    (heldKey: string, pitch: number, velocity: number) => {
      const playheadQ = latest.current.clock?.signal.get() ?? lastQ.current;
      playedKeys.current.get(heldKey)?.voice?.release();
      playedKeys.current.set(heldKey, {
        pitch,
        voice: latest.current.onAudition(pitch, velocity, undefined, false),
      });
      syncPlayedPitches();
      finish(heldKey, playheadQ);
      holdNote(heldKey, pitch, velocity, playheadQ);
    },
    [finish, holdNote, syncPlayedPitches],
  );
  const releaseKey = useCallback(
    (heldKey: string) => {
      playedKeys.current.get(heldKey)?.voice?.release();
      playedKeys.current.delete(heldKey);
      syncPlayedPitches();
      finish(heldKey, latest.current.clock?.signal.get() ?? lastQ.current);
    },
    [finish, syncPlayedPitches],
  );

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    const stopListening = hub.listen(
      createCaptureListener({
        hub,
        held,
        pressed,
        lastQ,
        latest,
        finish,
        holdNote,
        syncPlayedPitches,
      }),
    );
    return () => {
      stopListening();
      finishAll(lastQ.current);
      // The hub no longer tells this listener about keys coming up.
      for (const { inputId, voice } of pressed.current.values()) {
        voice?.release();
        mpeInputFor(hub, inputId).releaseAll();
      }
      pressed.current.clear();
      syncPlayedPitches();
    };
  }, [enabled, hub, finish, finishAll, holdNote, syncPlayedPitches]);

  useEffect(() => {
    if (!signal) {
      return undefined;
    }
    lastQ.current = signal.get();
    return signal.subscribe(() => {
      const next = signal.get();
      if (next < lastQ.current) {
        finishAll(lastQ.current);
      }
      lastQ.current = next;
    });
  }, [signal, finishAll]);

  useEffect(() => {
    if (!isPlaying) {
      finishAll(lastQ.current);
    }
  }, [isPlaying, finishAll]);

  return {
    heldNotes,
    playedPitches,
    midi,
    playKey,
    releaseKey,
    finishHeld: finishAll,
  };
}
