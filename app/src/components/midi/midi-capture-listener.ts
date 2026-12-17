// The hub listener behind useMidiNoteCapture: auditions and holds each key
// as it goes down, ends it as it comes up, and feeds MPE expression to the
// keys a device has down.
import type { AuditionVoice } from "../../midi-audition.ts";
import type { ExpressionSample, MidiNote } from "../../midi-clip.ts";
import type {
  MidiInputHub,
  MidiInputInfo,
  MidiInputListener,
} from "../../midi-input/input-hub.ts";
import type { MidiKeyEvent } from "../../midi-input/keyboard-layout.ts";
import { midiKeyEvent } from "../../midi-input/keyboard-layout.ts";
import type { MidiMessage } from "../../midi-input/messages.ts";
import { type MpeInput, mpeInputFor } from "../../midi-input/mpe.ts";
import {
  type CaptureClip,
  createExpressionRecorder,
  type ExpressionRecorder,
  type HeldNote,
} from "../../midi-input/note-capture.ts";
import type { FxModulationClock } from "../fx/modulation-clock";

// A key that is down, as its device's expression reaches it.
export type PressedKey = {
  pitch: number;
  inputId: string;
  channel: number;
  pressedAtQ: number;
  recorder: ExpressionRecorder;
  voice: AuditionVoice | undefined;
};

export type CaptureLatest = {
  clip: CaptureClip;
  clock: Pick<FxModulationClock, "signal" | "isPlaying"> | null;
  onAudition: (
    pitch: number,
    velocity: number,
    expression: ExpressionSample | undefined,
    hold: boolean,
  ) => AuditionVoice | undefined;
  onCapture: (note: MidiNote) => void;
};

export type CaptureListenerState = {
  hub: MidiInputHub;
  held: { current: Map<string, HeldNote> };
  pressed: { current: Map<string, PressedKey> };
  lastQ: { current: number };
  latest: { current: CaptureLatest };
  finish: (key: string, playheadQ: number) => void;
  holdNote: (
    heldKey: string,
    pitch: number,
    velocity: number,
    playheadQ: number,
  ) => void;
  syncPlayedPitches: () => void;
};

// Holds the auditions of the keys `inputId` has down, once it plays MPE.
function holdPressedKeys(
  pressed: Map<string, PressedKey>,
  mpe: MpeInput,
  inputId: string,
) {
  for (const press of pressed.values()) {
    if (press.inputId === inputId) {
      press.voice?.hold();
      const sample = mpe.sampleOf(press.channel);
      if (sample) {
        press.voice?.update(sample);
      }
    }
  }
}

// Runs `change` on `mpe`, holding the keys down if it turned MPE on.
function changeMpe(
  pressed: Map<string, PressedKey>,
  mpe: MpeInput,
  inputId: string,
  change: () => void,
) {
  const wasActive = mpe.isActive();
  change();
  if (!wasActive && mpe.isActive()) {
    holdPressedKeys(pressed, mpe, inputId);
  }
}

function receiveExpression(
  state: CaptureListenerState,
  input: MidiInputInfo,
  message: MidiMessage,
  playheadQ: number,
) {
  const mpe = mpeInputFor(state.hub, input.id);
  const pressed = state.pressed.current;
  changeMpe(pressed, mpe, input.id, () => mpe.receive(message));
  for (const press of pressed.values()) {
    const sample = press.inputId === input.id && mpe.sampleOf(press.channel);
    if (sample) {
      press.recorder.add(playheadQ - press.pressedAtQ, sample);
      if (mpe.isActive()) {
        press.voice?.update(sample);
      }
    }
  }
}

function pressKey(
  state: CaptureListenerState,
  input: MidiInputInfo,
  key: Extract<MidiKeyEvent, { down: true }>,
  heldKey: string,
  playheadQ: number,
) {
  const mpe = mpeInputFor(state.hub, input.id);
  const pressed = state.pressed.current;
  const { onAudition } = state.latest.current;
  changeMpe(pressed, mpe, input.id, () => mpe.pressed(key.channel, key.pitch));
  const sample = mpe.sampleOf(key.channel);
  const voice = mpe.isActive()
    ? onAudition(key.pitch, key.velocity, sample, true)
    : onAudition(key.pitch, key.velocity, undefined, false);
  const recorder = createExpressionRecorder();
  if (sample) {
    recorder.add(0, sample);
  }
  pressed.set(heldKey, {
    pitch: key.pitch,
    inputId: input.id,
    channel: key.channel,
    pressedAtQ: playheadQ,
    recorder,
    voice,
  });
  state.syncPlayedPitches();
  state.holdNote(heldKey, key.pitch, key.velocity, playheadQ);
}

function receiveMessage(
  state: CaptureListenerState,
  input: MidiInputInfo,
  message: MidiMessage,
) {
  const playheadQ =
    state.latest.current.clock?.signal.get() ?? state.lastQ.current;
  const key = midiKeyEvent(message, input.mapping);
  if (!key) {
    if (message.type !== "note-on" && message.type !== "note-off") {
      receiveExpression(state, input, message, playheadQ);
    }
    return;
  }
  const heldKey = `${input.id}:${key.channel}:${key.pitch}`;
  state.finish(heldKey, playheadQ);
  state.pressed.current.get(heldKey)?.voice?.release();
  state.pressed.current.delete(heldKey);
  if (key.down) {
    pressKey(state, input, key, heldKey, playheadQ);
    return;
  }
  state.syncPlayedPitches();
  mpeInputFor(state.hub, input.id).released(key.channel, key.pitch);
}

function disconnect(state: CaptureListenerState, input: MidiInputInfo) {
  for (const key of [...state.held.current.keys()]) {
    if (key.startsWith(`${input.id}:`)) {
      state.finish(key, state.lastQ.current);
    }
  }
  for (const [key, press] of [...state.pressed.current]) {
    if (press.inputId === input.id) {
      press.voice?.release();
      state.pressed.current.delete(key);
    }
  }
  state.syncPlayedPitches();
  mpeInputFor(state.hub, input.id).releaseAll();
}

export function createCaptureListener(
  state: CaptureListenerState,
): MidiInputListener {
  return {
    message: (input, message) => receiveMessage(state, input, message),
    disconnected: (input) => disconnect(state, input),
  };
}
