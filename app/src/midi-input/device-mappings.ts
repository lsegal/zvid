// What MIDI devices send, as data: a mapping per device (see
// midi-devices.json and its README) records the port names that recognize it
// and the message each of its keys and controls sends at its factory
// defaults. Keys and pads act on the piano roll, and knobs and faders through
// device-controls.ts; the others are known so their messages are recognized
// and ignored.
import {
  expandControls,
  type MidiControl,
  type MidiControlType,
  type MidiDeviceMapping,
  normalizePortName,
} from "./device-mapping-schema.ts";
import type { MidiMessage } from "./messages.ts";

export { mappingProblems } from "./device-mapping-problems.ts";
export {
  expandControls,
  MIDI_CONTROL_KINDS,
  MIDI_CONTROL_TYPES,
  MIDI_RELATIVE_FORMATS,
  type MidiControl,
  type MidiControlEntry,
  type MidiControlKind,
  type MidiControlType,
  type MidiDeviceMapping,
  type MidiRelativeFormat,
} from "./device-mapping-schema.ts";

/**
 * The mapping recognizing the port `portName`: the one with the longest
 * matching port name, so "launchkey 49 mk3" beats "launchkey 49". Fragments
 * match whole words. Undefined for an unrecognized device, which falls back
 * to the standard keyboard layout.
 */
export function matchDeviceMapping(
  portName: string,
  mappings: readonly MidiDeviceMapping[],
): MidiDeviceMapping | undefined {
  const port = normalizePortName(portName);
  let best: MidiDeviceMapping | undefined;
  let bestLength = 0;
  for (const mapping of mappings) {
    for (const name of mapping.portNames) {
      const fragment = normalizePortName(name);
      if (fragment.length > bestLength && port.includes(fragment)) {
        best = mapping;
        bestLength = fragment.length;
      }
    }
  }
  return best;
}

/** The control of `mapping` that sends `message`, if it lists one. */
export function controlForMessage(
  mapping: MidiDeviceMapping,
  message: MidiMessage,
): MidiControl | undefined {
  const type = controlTypeOf(message);
  const number =
    message.type === "note-on" || message.type === "note-off"
      ? message.note
      : message.type === "cc"
        ? message.controller
        : undefined;
  return expandControls(mapping.controls).find(
    (control) =>
      control.type === type &&
      control.channel === message.channel &&
      control.number === number,
  );
}

function controlTypeOf(message: MidiMessage): MidiControlType {
  return message.type === "note-on" || message.type === "note-off"
    ? "note"
    : message.type;
}

/** The shipped mappings, loaded on demand: only MIDI users pay for them. */
export async function loadDeviceMappings(): Promise<MidiDeviceMapping[]> {
  const data = await import("./midi-devices.json");
  return data.default as MidiDeviceMapping[];
}
