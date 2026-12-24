// The types of the app's MIDI input hub (see input-hub.ts): the parts of Web
// MIDI it uses, what it tells listeners and taps, and its state.
import type { MidiDeviceMapping } from "./device-mappings.ts";
import type { MidiMessage } from "./messages.ts";
import type { MidiDeviceChoice } from "./preferences.ts";

// The parts of Web MIDI's MIDIAccess and MIDIInput the hub uses.
export type MidiInputPort = {
  id: string;
  name?: string | null;
  state: string;
  onmidimessage: ((event: { data: Uint8Array | null }) => void) | null;
};

export type MidiAccessLike = {
  inputs: { values: () => Iterable<MidiInputPort> };
  onstatechange: (() => void) | null;
};

/** A connected input, and its mapping when the device has one. */
export type MidiInputInfo = {
  id: string;
  name: string;
  mapping?: MidiDeviceMapping;
};

export type MidiInputListener = {
  // Asked before any listener hears a message. One that says yes is the only
  // one told, as when a key is mapped to a button rather than playing a note.
  claims?: (input: MidiInputInfo, message: MidiMessage) => boolean;
  message: (input: MidiInputInfo, message: MidiMessage) => void;
  disconnected: (input: MidiInputInfo) => void;
};

// Hears every message from every bound input, before it's parsed, and whether
// the input is one the hub delivers from (`active`) or one only monitored.
export type MidiInputTap = (
  input: MidiInputInfo,
  data: Uint8Array,
  active: boolean,
) => void;

type NoMidiAccess = "unavailable" | "denied";
/** Where the hub is in getting Web MIDI: asked for once MIDI is turned on. */
export type MidiAccessStatus = "idle" | "requesting" | "ready" | NoMidiAccess;

export type MidiInputState = {
  enabled: boolean;
  device: MidiDeviceChoice | null;
  access: MidiAccessStatus;
  // Every connected input, whichever of them is chosen.
  inputs: readonly MidiInputInfo[];
};

export type MidiInputHub = {
  listen: (listener: MidiInputListener) => () => void;
  // Taps see what bound inputs send; they don't bind any input themselves.
  tap: (tap: MidiInputTap) => () => void;
  // While any monitor is held and MIDI is on, every connected input is bound,
  // so taps see the devices nothing plays from too (#1693).
  monitor: () => () => void;
  subscribe: (listener: () => void) => () => void;
  getState: () => MidiInputState;
  setEnabled: (enabled: boolean) => void;
  chooseDevice: (device: MidiDeviceChoice | null) => void;
};
