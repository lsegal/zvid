// The shape of a MIDI device mapping (see device-mappings.ts): the kinds of
// control a device has, the messages they send, and a mapping's fields.
export const MIDI_CONTROL_KINDS = [
  "key",
  "pad",
  "knob",
  "encoder",
  "fader",
  "wheel",
  "button",
  "pedal",
  "strip",
  "joystick",
] as const;

export type MidiControlKind = (typeof MIDI_CONTROL_KINDS)[number];

export const MIDI_CONTROL_TYPES = [
  "note",
  "cc",
  "pitchbend",
  "pressure",
  "program",
  "sysex",
] as const;

export type MidiControlType = (typeof MIDI_CONTROL_TYPES)[number];

// How a relative encoder writes how far it turned, in seven bits: 1 is one
// step up in both, and one step down is 127 in two's complement and 65 in sign
// and magnitude, which Mackie Control style encoders use.
export const MIDI_RELATIVE_FORMATS = [
  "twos-complement",
  "sign-magnitude",
] as const;

export type MidiRelativeFormat = (typeof MIDI_RELATIVE_FORMATS)[number];

/**
 * A control, or with `count` a run of them: its message's note or CC
 * `number` rising by one per control, and `{n}` in its name counting from 1.
 * `channel` runs from 1 to 16. Only note and CC messages have a `number`.
 */
export type MidiControlEntry = {
  name: string;
  kind: MidiControlKind;
  type: MidiControlType;
  channel: number;
  number?: number;
  count?: number;
  // An encoder sending how far it turned, not where it is.
  relative?: MidiRelativeFormat;
};

export type MidiControl = Omit<MidiControlEntry, "count">;

export type MidiDeviceMapping = {
  id: string;
  manufacturer: string;
  model: string;
  // Lowercase fragments of the MIDI port names the device shows up under.
  portNames: string[];
  source: {
    url: string;
    title: string;
    // "documented": the messages were read from the source. "inventory":
    // the source lists the controls but not their messages, which follow
    // the convention for that kind of device.
    verification: "documented" | "inventory";
    // Any exception: a weak source, or controls it couldn't account for.
    note?: string;
  };
  controls: MidiControlEntry[];
};

/** `entries` with each run spread out into its controls. */
export function expandControls(
  entries: readonly MidiControlEntry[],
): MidiControl[] {
  return entries.flatMap(({ count = 1, ...entry }) =>
    Array.from({ length: count }, (_, index) => ({
      ...entry,
      name: entry.name.replaceAll("{n}", String(index + 1)),
      ...(entry.number === undefined ? {} : { number: entry.number + index }),
    })),
  );
}

// Lowercase with everything but letters and digits as single spaces, so
// "2- Launchkey Mini MK3 MIDI" and "LAUNCHKEY-MINI_MK3" compare alike.
export function normalizePortName(name: string) {
  return ` ${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;
}
