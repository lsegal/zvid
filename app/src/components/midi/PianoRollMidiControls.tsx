import { type ReactNode, useEffect, useState } from "react";
import {
  findChosenInput,
  type MidiInputHub,
  type MidiInputState,
  midiInputLabel,
} from "../../midi-input/input-hub.ts";
import { Select, type SelectOption } from "../ui/select";
import { MidiActivityLight } from "./MidiActivityLight";
import { PianoRollMidiStatus } from "./PianoRollMidiStatus";

const ALL_DEVICES = "all";
const MISSING_DEVICE = "missing";
const NO_CHOICE = "none";
const INPUT_VALUE_PREFIX = "input:";

const ACCESS_MESSAGES = {
  idle: "Requesting MIDI access",
  requesting: "Requesting MIDI access",
  unavailable: "MIDI unavailable",
  denied: "MIDI permission denied",
};

/**
 * Whether `target` is in the controls, including the device and grid size
 * lists' portals.
 */
export function isMidiControl(target: EventTarget) {
  return Boolean(
    (target as Element).closest(
      "[data-piano-roll-midi-controls], .piano-roll__midi-device-list, .piano-roll__grid-size-list",
    ),
  );
}

// The device selector's options and value, or a single message in their place
// when there's nothing to choose from.
function deviceSelection({ enabled, device, access, inputs }: MidiInputState) {
  const allDevices = { value: ALL_DEVICES, label: "All devices" };
  const only = (label: string) => ({
    value: NO_CHOICE,
    options: [{ value: NO_CHOICE, label }],
    disabled: true,
  });
  const chosen = device && findChosenInput(inputs, device);
  if (!enabled) {
    return only(
      chosen ? midiInputLabel(chosen) : (device?.name ?? allDevices.label),
    );
  }
  if (access !== "ready") {
    return only(ACCESS_MESSAGES[access]);
  }
  if (!inputs.length && !device) {
    return only("No MIDI devices");
  }
  const options: SelectOption<string>[] = [
    allDevices,
    ...inputs.map((input) => ({
      value: `${INPUT_VALUE_PREFIX}${input.id}`,
      label: midiInputLabel(input),
      adornment: (
        <MidiActivityLight
          decorative
          deviceId={input.id}
          label={`MIDI in from ${midiInputLabel(input)}`}
        />
      ),
    })),
  ];
  if (!device) {
    return { value: ALL_DEVICES, options, disabled: false };
  }
  if (chosen) {
    return {
      value: `${INPUT_VALUE_PREFIX}${chosen.id}`,
      options,
      disabled: false,
    };
  }
  options.push({
    value: MISSING_DEVICE,
    label: `Not connected: ${device.name}`,
  });
  return { value: MISSING_DEVICE, options, disabled: false };
}

// The piano roll header's MIDI device selector. With every device on, the
// status beside it says which ones are playing the roll.
export function PianoRollMidiControls({
  hub,
  state,
  children,
}: {
  hub: MidiInputHub;
  state: MidiInputState;
  children?: ReactNode;
}) {
  const { enabled, device, inputs } = state;
  const selection = deviceSelection(state);
  // While the list is open every device is read, so each one's light shows
  // when it sends, chosen or not.
  const [listOpen, setListOpen] = useState(false);
  useEffect(() => (listOpen ? hub.monitor() : undefined), [hub, listOpen]);
  function choose(value: string) {
    if (value === ALL_DEVICES) {
      hub.chooseDevice(null);
      return;
    }
    const input = inputs.find(
      ({ id }) => `${INPUT_VALUE_PREFIX}${id}` === value,
    );
    if (input) {
      hub.chooseDevice({ id: input.id, name: input.name });
    }
  }
  return (
    <div
      className="piano-roll__midi-controls"
      data-fx-no-drag
      data-piano-roll-midi-controls
    >
      {enabled && !device ? <PianoRollMidiStatus inputs={inputs} /> : null}
      <Select
        aria-label="MIDI device"
        className="piano-roll__midi-device"
        contentClassName="piano-roll__midi-device-list"
        disabled={selection.disabled}
        onOpenChange={setListOpen}
        onValueChange={choose}
        options={selection.options}
        value={selection.value}
      />
      {children}
    </div>
  );
}
