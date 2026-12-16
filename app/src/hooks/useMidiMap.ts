import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProjectState } from "../app/types.ts";
import type { KeyMapControls } from "../components/fx/key-map-context.ts";
import type { SessionEffect } from "../fx-stack.ts";
import { type MidiInputHub, midiInputHub } from "../midi-input/input-hub.ts";
import { midiKeyEvent } from "../midi-input/keyboard-layout.ts";
import { mpeInputFor } from "../midi-input/mpe.ts";
import type { MidiMapTarget } from "../midi-map.ts";
import type { SettledEditEffects } from "./settled-effect-edits.ts";
import { padId } from "./useKeyMap.ts";
import {
  midiButtonPropsFor,
  useMidiMapEditKeys,
} from "./useMidiMap-buttons.ts";
import { createMidiMapKeys } from "./useMidiMap-keys.ts";
import { createMidiMapKnobs } from "./useMidiMap-knobs.ts";

const NO_PADS: ReadonlySet<string> = new Set();

export type MidiMapInputs = {
  hub?: MidiInputHub;
  keyMap: KeyMapControls;
  effects: SessionEffect[];
  midiMappings: ProjectState["midiMappings"];
  commitProjectChange: (
    label: string,
    updater: (current: ProjectState) => ProjectState,
  ) => void;
  amendProject: (updater: (current: ProjectState) => ProjectState) => void;
  editEffects: SettledEditEffects;
  setStatus: (status: string) => void;
};

// MIDI Map mode, the mapped MIDI keys and controls, and the Key Map's controls
// with it: the effect buttons belong to whichever is mapping, and turning one on
// turns the other off, so a click selects a button for one of them. Knobs and
// faders are the MIDI Map's alone. A mapped CC or pitch bend is claimed, which
// keeps it from a device's built-in role (#1615). The hub only delivers what the
// MIDI control and device selection let through. It's only listened to while
// there's something to hear.
export function useMidiMap({
  hub = midiInputHub,
  keyMap,
  effects,
  midiMappings,
  commitProjectChange,
  amendProject,
  editEffects,
  setStatus,
}: MidiMapInputs): {
  keyMap: KeyMapControls;
  midiMap: Pick<KeyMapControls, "active" | "toggle">;
} {
  const [active, setActive] = useState(false);
  const [selected, setSelected] = useState<MidiMapTarget | null>(null);
  const [heldPads, setHeldPads] = useState(NO_PADS);
  const selectedTarget =
    selected && effects.some((effect) => effect.id === selected.effectId)
      ? selected
      : null;
  // The last control assigned, until the assignment has rendered: a control
  // sends a run of messages, and they make one mapping and one undo step.
  const assigningRef = useRef<string | null>(null);
  const latestRef = useRef({
    active,
    selected: selectedTarget,
    effects,
    midiMappings,
    commitProjectChange,
    amendProject,
    editEffects,
  });
  if (latestRef.current.midiMappings !== midiMappings) {
    assigningRef.current = null;
  }
  latestRef.current = {
    active,
    selected: selectedTarget,
    effects,
    midiMappings,
    commitProjectChange,
    amendProject,
    editEffects,
  };

  const listening = active || Boolean(midiMappings?.length);

  useEffect(() => {
    if (!listening) {
      return undefined;
    }
    // What each device has shown of MPE, kept apart from the hub's: it has to
    // be known with no piano roll open, and a roll watches for a device turning
    // out to play MPE as it reads the same messages into the hub's.
    const mpeOwner = {};
    const keys = createMidiMapKeys({ latestRef, mpeOwner, setHeldPads });
    const knobs = createMidiMapKnobs({
      latestRef,
      assigningRef,
      mpeOwner,
      keyHeldFor: keys.keyHeldFor,
    });
    const stopListening = hub.listen({
      claims(input, message) {
        const key = midiKeyEvent(message, input.mapping);
        if (key) {
          return keys.claims(input, key);
        }
        mpeInputFor(mpeOwner, input.id).receive(message);
        return knobs.claims(input, message);
      },
      message(input, message) {
        const key = midiKeyEvent(message, input.mapping);
        if (key) {
          keys.message(input, key);
        } else {
          knobs.message(input, message);
        }
      },
      disconnected(input) {
        keys.disconnected(input);
        mpeInputFor(mpeOwner, input.id).releaseAll();
        knobs.disconnected(input);
      },
    });
    return () => {
      stopListening();
      knobs.flush();
      setHeldPads(NO_PADS);
    };
  }, [hub, listening]);

  useMidiMapEditKeys(active, latestRef, setSelected);

  const keyMapRef = useRef(keyMap);
  keyMapRef.current = keyMap;
  const toggle = useCallback(() => {
    const next = !latestRef.current.active;
    if (next && keyMapRef.current.active) {
      keyMapRef.current.toggle();
    }
    setActive(next);
    setSelected(null);
    setStatus(
      next
        ? "MIDI Map: click an effect button, knob or fader, then press a MIDI key or move a control. Delete removes its mapping, Esc cancels."
        : "MIDI Map off.",
    );
  }, [setStatus]);

  return useMemo(() => {
    const midiButtonProps = midiButtonPropsFor({
      active,
      midiMappings,
      selectedTarget,
      setSelected,
    });
    return {
      keyMap: {
        ...keyMap,
        // Turning the Key Map on takes the buttons back.
        toggle: () => {
          if (active) {
            setActive(false);
            setSelected(null);
          }
          keyMap.toggle();
        },
        buttonProps: active ? midiButtonProps : keyMap.buttonProps,
        knobProps: active ? midiButtonProps : keyMap.knobProps,
        isPadHeld: (effectId, pad) =>
          keyMap.isPadHeld(effectId, pad) || heldPads.has(padId(effectId, pad)),
      },
      midiMap: { active, toggle },
    };
  }, [active, heldPads, keyMap, midiMappings, selectedTarget, toggle]);
}
