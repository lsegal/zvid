import type { ProjectState } from "../app/types.ts";
import { drumRackParams } from "../fx/effects/drum-rack/drum-media.ts";
import { parseDrumRack } from "../fx/effects/drum-rack/drum-rack.ts";
import type { SessionEffect } from "../fx-stack.ts";
import {
  type KeyMapTarget,
  mappableKey,
  pressKeyMapTarget,
} from "../key-map.ts";
import { auditionRackPad } from "../recording/armed-audition.ts";
import { hasOpenPopup } from "../space-shortcut.ts";

export function padId(effectId: string, pad: number) {
  return `${effectId}:${pad}`;
}

export type EditEffects = (
  label: string,
  updater: (effects: SessionEffect[]) => SessionEffect[],
) => void;

/**
 * Does what clicking each of `targets` does, skipping buttons that are gone.
 * Returns whether any was there, and the Drum Rack pads this holds down.
 */
export function fireMappedButtons(
  targets: readonly KeyMapTarget[],
  effects: SessionEffect[],
  editEffects: EditEffects,
) {
  const pads: string[] = [];
  let fired = false;
  for (const target of targets) {
    const press = pressKeyMapTarget(effects, target);
    if (!press) {
      continue;
    }
    fired = true;
    if (press.kind === "pad") {
      pads.push(padId(target.effectId, press.pad));
      void auditionRackPad(
        target.effectId,
        press.pad,
        drumRackParams(parseDrumRack(press.settings)),
      );
    } else {
      // Each works from the edit before it, as separate clicks would.
      editEffects(press.label, (effects) => {
        const next = pressKeyMapTarget(effects, target);
        return next?.kind === "edit" ? next.effects : effects;
      });
    }
  }
  return { fired, pads };
}

// A key press a menu or dialog should get, not a mapping.
export function isKeyForPopup() {
  return (
    hasOpenPopup(document) ||
    Boolean(document.querySelector('[role="dialog"], [role="alertdialog"]'))
  );
}

// The buttons still there that are mapped to the event's key.
export function mappedKeyTargets(
  event: KeyboardEvent,
  effects: SessionEffect[],
  mappings: ProjectState["keyMappings"],
) {
  const key = mappableKey(event);
  if (key === undefined) {
    return [];
  }
  return (mappings ?? []).flatMap(({ key: mapped, target }) =>
    mapped === key && pressKeyMapTarget(effects, target) ? [target] : [],
  );
}

// `held` without the released pads that no other held key still holds.
export function withoutReleasedPads(
  held: ReadonlySet<string>,
  released: readonly string[],
  stillHeld: ReadonlySet<string>,
) {
  const next = new Set(held);
  for (const pad of released) {
    if (!stillHeld.has(pad)) {
      next.delete(pad);
    }
  }
  return next;
}
