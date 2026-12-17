import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProjectState } from "../app/types.ts";
import {
  INACTIVE_KEY_MAP,
  type KeyMapButtonProps,
  type KeyMapControls,
} from "../components/fx/key-map-context.ts";
import type { SessionEffect } from "../fx-stack.ts";
import { type KeyMapTarget, keyMapTargetId } from "../key-map.ts";
import { mappingButtonProps } from "./useKeyMap-buttons.ts";
import { createKeyMapListeners, type KeyMapLatest } from "./useKeyMap-keys.ts";
import { type EditEffects, padId } from "./useKeyMap-press.ts";

export {
  fireMappedButtons,
  isKeyForPopup,
  padId,
} from "./useKeyMap-press.ts";

const NO_PADS: ReadonlySet<string> = new Set();
const NOT_MAPPING: KeyMapButtonProps = {};

export type KeyMapInputs = {
  effects: SessionEffect[];
  keyMappings: ProjectState["keyMappings"];
  commitProjectChange: (
    label: string,
    updater: (current: ProjectState) => ProjectState,
  ) => void;
  editEffects: EditEffects;
  setStatus: (status: string) => void;
};

// Mapping mode and the mapped keys. Both listen on the window in the capture
// phase, ahead of the global shortcuts, a focused control and the shortcuts
// that listen on it, so a mapped key takes priority over them all. Space,
// Escape and Ctrl/Cmd combinations aren't mapped, so they carry on through.
export function useKeyMap({
  effects,
  keyMappings,
  commitProjectChange,
  editEffects,
  setStatus,
}: KeyMapInputs): KeyMapControls {
  const [active, setActive] = useState(false);
  const [selected, setSelected] = useState<KeyMapTarget | null>(null);
  const [heldPads, setHeldPads] = useState(NO_PADS);
  // The keys down that pressed a mapping, by code, so a release matches even
  // if Shift changed which character the key makes. Each has the pads it holds.
  const heldKeysRef = useRef(new Map<string, readonly string[]>());
  const selectedTarget =
    selected && effects.some((effect) => effect.id === selected.effectId)
      ? selected
      : null;

  const latest: KeyMapLatest = {
    active,
    selected: selectedTarget,
    effects,
    keyMappings,
    commitProjectChange,
    editEffects,
  };
  const latestRef = useRef(latest);
  latestRef.current = latest;

  const releaseHeldKeys = useCallback(() => {
    heldKeysRef.current.clear();
    setHeldPads(NO_PADS);
  }, []);

  useEffect(() => {
    const { onKeyDown, onKeyUp } = createKeyMapListeners({
      latestRef,
      heldKeysRef,
      setSelected,
      setHeldPads,
    });
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", releaseHeldKeys);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", releaseHeldKeys);
    };
  }, [releaseHeldKeys]);

  const toggle = useCallback(() => {
    const next = !latestRef.current.active;
    setActive(next);
    setSelected(null);
    releaseHeldKeys();
    setStatus(
      next
        ? "Key Map: click an effect button, then press a key. Delete removes its key, Esc cancels."
        : "Key Map off.",
    );
  }, [releaseHeldKeys, setStatus]);

  return useMemo(() => {
    const selectedId = selectedTarget && keyMapTargetId(selectedTarget);
    return {
      active,
      toggle,
      buttonProps: (target) =>
        active
          ? mappingButtonProps(target, {
              keyMappings,
              selectedId,
              select: setSelected,
            })
          : NOT_MAPPING,
      knobProps: INACTIVE_KEY_MAP.knobProps,
      isPadHeld: (effectId, pad) => heldPads.has(padId(effectId, pad)),
    };
  }, [active, heldPads, keyMappings, selectedTarget, toggle]);
}
