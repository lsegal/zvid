import { patchProjectState } from "../app/session-project.ts";
import type { ProjectState } from "../app/types.ts";
import { effectHistoryLabels, type SessionEffect } from "../fx-stack.ts";
import { keyMapTargetId } from "../key-map.ts";
import { knobParameter, moveEffectParameter } from "../midi-device-targets.ts";
import { type CcReading, cc14Reader } from "../midi-input/cc14.ts";
import {
  ccMoveReader,
  type DeviceControlMove,
  isRelativeCc,
  pitchBendMove,
} from "../midi-input/device-controls.ts";
import type { MidiInputInfo } from "../midi-input/input-hub.ts";
import type { MidiMessage } from "../midi-input/messages.ts";
import { BEND_CENTER, mpeInputFor } from "../midi-input/mpe.ts";
import {
  assignMidiMapping,
  faderTouchNote,
  findMidiMapping,
  type MidiKnobTarget,
  type MidiMapping,
  type MidiMapTarget,
  midiCcTargets,
  midiPitchBendTargets,
} from "../midi-map.ts";
import { pitchName } from "../midi-piano-roll.ts";
import {
  type SettledEditEffects,
  settledEffectEdits,
} from "./settled-effect-edits.ts";

// How long a bend begun with a key down has to rest before it can assign.
const WHEEL_REST_MS = 1000;

type CcMessage = Extract<MidiMessage, { type: "cc" }>;
type BendMessage = Extract<MidiMessage, { type: "pitchbend" }>;
type KnobReading = CcReading | BendMessage;

// What the listener reads of the hook's latest render.
export type MidiMapLatest = {
  active: boolean;
  selected: MidiMapTarget | null;
  effects: SessionEffect[];
  midiMappings: ProjectState["midiMappings"];
  commitProjectChange: (
    label: string,
    updater: (current: ProjectState) => ProjectState,
  ) => void;
  amendProject: (updater: (current: ProjectState) => ProjectState) => void;
  editEffects: SettledEditEffects;
};

export type MidiMapLatestRef = { readonly current: MidiMapLatest };
export type AssigningRef = { current: string | null };

export function heldKeyId(
  input: MidiInputInfo,
  { channel, pitch }: { channel: number; pitch: number },
) {
  return `${input.id}:${channel}:${pitch}`;
}

// What a mapped key or control shows on its button or knob while mapping.
export function mappingLabel(mapping: MidiMapping | undefined) {
  if (!mapping) {
    return undefined;
  }
  if (mapping.pitchBend) {
    return `PB ${mapping.channel}`;
  }
  return mapping.controller === undefined
    ? pitchName(mapping.note)
    : `CC ${mapping.controller}`;
}

// The knobs and faders a CC or pitch bend drives, leaving out any that are
// gone.
function knobsOf(latest: MidiMapLatest, message: KnobReading) {
  const { effects: current, midiMappings: mappings } = latest;
  const targets =
    message.type === "cc"
      ? midiCcTargets(mappings, message.channel, message.controller)
      : midiPitchBendTargets(mappings, message.channel);
  return targets.flatMap((target) => {
    const effect = current.find((item) => item.id === target.effectId);
    return effect && knobParameter(effect, target.parameter)
      ? [{ target, effect }]
      : [];
  });
}

function readerFor<T>(readers: Map<string, T>, id: string, create: () => T) {
  let read = readers.get(id);
  if (!read) {
    read = create();
    readers.set(id, read);
  }
  return read;
}

function isKnobMessage(
  message: MidiMessage,
): message is CcMessage | BendMessage {
  return message.type === "cc" || message.type === "pitchbend";
}

// Whether a mapping already assigns what `mapping` would.
function sameAssignment(
  existing: MidiMapping | undefined,
  mapping: MidiMapping,
) {
  return (
    existing?.channel === mapping.channel &&
    mappingLabel(existing) === mappingLabel(mapping)
  );
}

function assignControl(
  latest: MidiMapLatest,
  assigningRef: AssigningRef,
  target: MidiKnobTarget,
  message: KnobReading,
) {
  const { channel } = message;
  const mapping: MidiMapping =
    message.type === "cc"
      ? { controller: message.controller, channel, target }
      : { pitchBend: true, channel, target };
  const existing = findMidiMapping(latest.midiMappings, target);
  const id = `${mappingLabel(mapping)}:${channel}:${keyMapTargetId(target)}`;
  if (sameAssignment(existing, mapping) || assigningRef.current === id) {
    return;
  }
  assigningRef.current = id;
  latest.commitProjectChange("Map MIDI Control", (current) =>
    patchProjectState(current, {
      midiMappings: assignMidiMapping(current.midiMappings, mapping),
    }),
  );
}

type KnobInputs = {
  latestRef: MidiMapLatestRef;
  assigningRef: AssigningRef;
  mpeOwner: object;
  // Whether a key of `input` is down, other than the note `exceptId` holds.
  keyHeldFor: (input: MidiInputInfo, exceptId: string) => boolean;
};

// The MIDI Map's knobs and faders: reading CCs and pitch bends, moving the
// knobs they're mapped to, and assigning them while mapping.
export function createMidiMapKnobs({
  latestRef,
  assigningRef,
  mpeOwner,
  keyHeldFor,
}: KnobInputs) {
  // When each channel's bend was last taken for a wheel, by input and channel.
  const wheelBends = new Map<string, number>();
  // Each device's 14-bit controls, and the reading of the message in hand:
  // the hub asks to claim a message before delivering it.
  const cc14Readers = new Map<string, ReturnType<typeof cc14Reader>>();
  // Each device's 7-bit controls, read in order to tell encoders from knobs.
  const moveReaders = new Map<string, ReturnType<typeof ccMoveReader>>();
  let reading: KnobReading | undefined;
  // Where the message in hand moves its knobs: nothing while it's held.
  let move: DeviceControlMove | undefined;
  const { edit: editSettled, flush } = settledEffectEdits((...args) =>
    latestRef.current.editEffects(...args),
  );

  // Relative encoders send steps, which have no second half to pair.
  const readCc = (input: MidiInputInfo, message: CcMessage): CcReading =>
    isRelativeCc(input.mapping, message)
      ? message
      : readerFor(cc14Readers, input.id, cc14Reader)(message);

  const readMove = (
    input: MidiInputInfo,
    read: KnobReading,
  ): DeviceControlMove | undefined => {
    if (read.type === "pitchbend") {
      return pitchBendMove(read);
    }
    if (read.to !== undefined) {
      return { to: read.to };
    }
    return readerFor(moveReaders, input.id, ccMoveReader)(input.mapping, read);
  };

  // Whether a bend is played along with a note, or on an MPE device.
  const bendIsWheel = (input: MidiInputInfo, channel: number) =>
    keyHeldFor(input, heldKeyId(input, faderTouchNote(channel))) ||
    mpeInputFor(mpeOwner, input.id).isActive();

  // Whether a bend is a fader being moved, as far as can be told, rather than
  // a wheel played along with a note or springing back from one.
  const bendAssigns = (
    input: MidiInputInfo,
    { channel, value }: BendMessage,
  ) => {
    const id = `${input.id}:${channel}`;
    const now = performance.now();
    if (bendIsWheel(input, channel)) {
      wheelBends.set(id, now);
      return false;
    }
    if (value === BEND_CENTER) {
      wheelBends.delete(id);
      return false;
    }
    const last = wheelBends.get(id);
    if (last !== undefined && now - last < WHEEL_REST_MS) {
      wheelBends.set(id, now);
      return false;
    }
    wheelBends.delete(id);
    return true;
  };

  const moveKnobs = (message: KnobReading, to: DeviceControlMove) => {
    const knobs = knobsOf(latestRef.current, message);
    const [first] = knobs;
    if (!first) {
      return;
    }
    editSettled(
      effectHistoryLabels.parameter(
        first.effect.effectName,
        first.target.parameter,
      ),
      (effects) =>
        knobs.reduce(
          (next, { target }) =>
            moveEffectParameter(next, target.effectId, target.parameter, to),
          effects,
        ),
    );
  };

  const assigns = (input: MidiInputInfo, read: KnobReading) =>
    read.type === "cc" || bendAssigns(input, read);

  return {
    // Reads a message that isn't a key, and whether the MIDI Map takes it.
    claims(input: MidiInputInfo, message: MidiMessage) {
      if (!isKnobMessage(message)) {
        return false;
      }
      reading = message.type === "cc" ? readCc(input, message) : message;
      move = readMove(input, reading);
      return (
        latestRef.current.selected?.kind === "number" ||
        knobsOf(latestRef.current, reading).length > 0
      );
    },
    message(input: MidiInputInfo, message: MidiMessage) {
      if (!isKnobMessage(message) || !reading) {
        return;
      }
      const latest = latestRef.current;
      const target = latest.selected;
      if (!latest.active) {
        if (move) {
          moveKnobs(reading, move);
        }
        return;
      }
      if (target?.kind === "number" && assigns(input, reading)) {
        assignControl(latest, assigningRef, target, reading);
      }
    },
    disconnected(input: MidiInputInfo) {
      cc14Readers.delete(input.id);
    },
    flush,
  };
}
