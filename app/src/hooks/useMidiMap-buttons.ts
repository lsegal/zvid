import { useEffect } from "react";
import { patchProjectState } from "../app/session-project.ts";
import { isEditableEventTarget } from "../app/util.ts";
import type { KeyMapButtonProps } from "../components/fx/key-map-context.ts";
import { keyMapTargetId } from "../key-map.ts";
import {
  findMidiMapping,
  type MidiMapTarget,
  removeMidiMapping,
} from "../midi-map.ts";
import { isKeyForPopup } from "./useKeyMap.ts";
import { type MidiMapLatestRef, mappingLabel } from "./useMidiMap-knobs.ts";

const NOT_MAPPING: KeyMapButtonProps = {};

type ButtonInputs = {
  active: boolean;
  midiMappings: MidiMapLatestRef["current"]["midiMappings"];
  selectedTarget: MidiMapTarget | null;
  setSelected: (target: MidiMapTarget | null) => void;
};

// The props of an effect button, knob or fader while the MIDI Map has them.
export function midiButtonPropsFor({
  active,
  midiMappings,
  selectedTarget,
  setSelected,
}: ButtonInputs) {
  const selectedId = selectedTarget && keyMapTargetId(selectedTarget);
  return (target: MidiMapTarget): KeyMapButtonProps => {
    if (!active) {
      return NOT_MAPPING;
    }
    const label = mappingLabel(findMidiMapping(midiMappings, target));
    // Stops the press in the capture phase, so the button neither activates
    // nor starts a drag of its device.
    const swallow = (event: { stopPropagation: () => void }) =>
      event.stopPropagation();
    return {
      ...(label === undefined ? {} : { "data-key-map-key": label }),
      "data-key-map":
        keyMapTargetId(target) === selectedId ? "selected" : "mappable",
      onClickCapture: (event) => {
        swallow(event);
        setSelected(target);
      },
      // A knob's or fader's double click resets it.
      onDoubleClickCapture: swallow,
      onPointerDownCapture: swallow,
    };
  };
}

function isDeleteKey(key: string) {
  return key === "Delete" || key === "Backspace";
}

// Delete removes the selected button's key and Escape cancels, as in the
// Key Map. MIDI keys and controls are what assign.
export function useMidiMapEditKeys(
  active: boolean,
  latestRef: MidiMapLatestRef,
  setSelected: (target: MidiMapTarget | null) => void,
) {
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const { selected: target, commitProjectChange: commit } =
        latestRef.current;
      if (!target || isEditableEventTarget(event.target) || isKeyForPopup()) {
        return;
      }
      if (event.key === "Escape") {
        setSelected(null);
      } else if (!isDeleteKey(event.key)) {
        return;
      } else if (!event.repeat) {
        commit("Remove MIDI Mapping", (current) =>
          patchProjectState(current, {
            midiMappings: removeMidiMapping(current.midiMappings, target),
          }),
        );
      }
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, latestRef, setSelected]);
}
