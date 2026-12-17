import type { Dispatch, SetStateAction } from "react";
import { patchProjectState } from "../app/session-project.ts";
import type { ProjectState } from "../app/types.ts";
import { isEditableEventTarget } from "../app/util.ts";
import type { SessionEffect } from "../fx-stack.ts";
import {
  assignKeyMapping,
  type KeyMapTarget,
  mappableKey,
  removeKeyMapping,
} from "../key-map.ts";
import { computerKeyboardEntry } from "../midi-input/computer-keyboard.ts";
import {
  type EditEffects,
  fireMappedButtons,
  isKeyForPopup,
  mappedKeyTargets,
  withoutReleasedPads,
} from "./useKeyMap-press.ts";

// The latest render's state, read by the window listeners.
export type KeyMapLatest = {
  active: boolean;
  selected: KeyMapTarget | null;
  effects: SessionEffect[];
  keyMappings: ProjectState["keyMappings"];
  commitProjectChange: (
    label: string,
    updater: (current: ProjectState) => ProjectState,
  ) => void;
  editEffects: EditEffects;
};

export type KeyMapListenerContext = {
  latestRef: { current: KeyMapLatest };
  // The keys down that pressed a mapping, by code, with the pads each holds.
  heldKeysRef: { current: Map<string, readonly string[]> };
  setSelected: Dispatch<SetStateAction<KeyMapTarget | null>>;
  setHeldPads: Dispatch<SetStateAction<ReadonlySet<string>>>;
};

function consume(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
}

function commitMappings(
  ctx: KeyMapListenerContext,
  label: string,
  update: (mappings: ProjectState["keyMappings"]) => typeof mappings,
) {
  ctx.latestRef.current.commitProjectChange(label, (current) =>
    patchProjectState(current, {
      keyMappings: update(current.keyMappings),
    }),
  );
}

// In mapping mode: Escape cancels, Delete removes the button's key, and any
// other mappable key maps it.
function handleMappingKey(
  ctx: KeyMapListenerContext,
  event: KeyboardEvent,
  target: KeyMapTarget,
) {
  if (event.key === "Escape") {
    consume(event);
    ctx.setSelected(null);
    return;
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    consume(event);
    if (!event.repeat) {
      commitMappings(ctx, "Remove Key Mapping", (mappings) =>
        removeKeyMapping(mappings, target),
      );
    }
    return;
  }
  const key = mappableKey(event);
  if (key === undefined) {
    return;
  }
  consume(event);
  if (!event.repeat) {
    commitMappings(ctx, "Map Key", (mappings) =>
      assignKeyMapping(mappings, target, key),
    );
  }
}

function pressMappedKey(ctx: KeyMapListenerContext, event: KeyboardEvent) {
  // Key input is off, or the piano roll is playing notes from the
  // keyboard's letters.
  if (
    !computerKeyboardEntry.getState().enabled ||
    computerKeyboardEntry.claimsKey(event)
  ) {
    return;
  }
  const { effects: current, keyMappings: mappings } = ctx.latestRef.current;
  const targets = mappedKeyTargets(event, current, mappings);
  if (!targets.length) {
    return;
  }
  consume(event);
  // A held key doesn't retrigger through key repeat.
  const code = event.code || event.key;
  if (event.repeat || ctx.heldKeysRef.current.has(code)) {
    return;
  }

  const { pads } = fireMappedButtons(
    targets,
    current,
    ctx.latestRef.current.editEffects,
  );
  ctx.heldKeysRef.current.set(code, pads);
  if (pads.length) {
    ctx.setHeldPads((held) => new Set([...held, ...pads]));
  }
}

// The window's key listeners for mapping mode and the mapped keys.
export function createKeyMapListeners(ctx: KeyMapListenerContext) {
  const onKeyDown = (event: KeyboardEvent) => {
    if (isEditableEventTarget(event.target) || isKeyForPopup()) {
      return;
    }
    const { active: mapping, selected: target } = ctx.latestRef.current;
    if (!mapping) {
      pressMappedKey(ctx, event);
    } else if (target) {
      handleMappingKey(ctx, event, target);
    }
  };

  const onKeyUp = (event: KeyboardEvent) => {
    const code = event.code || event.key;
    const heldKeys = ctx.heldKeysRef.current;
    const pads = heldKeys.get(code);
    if (!pads) {
      return;
    }
    consume(event);
    heldKeys.delete(code);
    if (pads.length) {
      const stillHeld = new Set([...heldKeys.values()].flat());
      ctx.setHeldPads((held) => withoutReleasedPads(held, pads, stillHeld));
    }
  };

  return { onKeyDown, onKeyUp };
}
