import { useCallback } from "react";
import { FILL_CLIP_ACCENT, FILL_CLIP_TINT } from "../app/constants.ts";
import { patchProjectState } from "../app/session-project.ts";
import type { ProjectState } from "../app/types.ts";
import { getSwatch } from "../app/util.ts";
import { addFillClip, getDefaultFillColor } from "../fill-clip.ts";
import { addFxClip } from "../fx-clip.ts";
import type { SyntheticClipOptions } from "../synthetic-clip.ts";
import { addTextClip } from "../text-clip.ts";
import type { ClipInsertionInputs } from "./useClipInsertion.ts";

// A kind of clip made on a layer rather than from source media.
type LaneClipKind = {
  idPrefix: string;
  label: string;
  status: (laneName: string) => string;
  // The project patch that adds the clip. `layerAccent` is the layer's own
  // accent color, if it has one.
  add: (
    current: ProjectState,
    options: SyntheticClipOptions,
    layerAccent: string | undefined,
  ) => Partial<ProjectState>;
};

// The clip gets its own Color effect, in the layer's accent color or neutral
// gray.
const FILL_CLIP: LaneClipKind = {
  idPrefix: "fill",
  label: "Insert fill clip",
  status: (laneName) => `Inserted a fill on ${laneName}.`,
  add: (current, options, layerAccent) => {
    const result = addFillClip(current, {
      ...options,
      color: getDefaultFillColor(layerAccent),
      effectId: crypto.randomUUID(),
    });
    return { clips: result.clips, effects: result.effects };
  },
};

// The clip gets its own Text effect with its defaults.
const TEXT_CLIP: LaneClipKind = {
  idPrefix: "text",
  label: "Insert text clip",
  status: (laneName) => `Inserted text on ${laneName}.`,
  add: (current, options) => {
    const result = addTextClip(current, {
      ...options,
      effectId: crypto.randomUUID(),
    });
    return { clips: result.clips, effects: result.effects };
  },
};

// The clip starts with no effects, so it changes nothing yet.
const FX_CLIP: LaneClipKind = {
  idPrefix: "fx",
  label: "Insert FX clip",
  status: (laneName) => `Inserted an FX clip on ${laneName}.`,
  add: (current, options) => ({ clips: addFxClip(current, options).clips }),
};

export type LaneClipInsertionInputs = Pick<
  ClipInsertionInputs,
  | "bpm"
  | "dispatchProject"
  | "lanes"
  | "setPendingSelection"
  | "setSelectedClipId"
  | "setStatus"
>;

// Inserts fill, text and FX clips over `durationQ` quarters from `startQ` on
// layer `laneId` and selects them. Each returns the new clip's id.
export function useLaneClipInsertion({
  bpm,
  dispatchProject,
  lanes,
  setPendingSelection,
  setSelectedClipId,
  setStatus,
}: LaneClipInsertionInputs) {
  const insertLaneClip = useCallback(
    (kind: LaneClipKind, laneId: string, startQ: number, durationQ: number) => {
      const lane = lanes.find((candidate) => candidate.id === laneId);
      if (!lane || !(durationQ > 0)) {
        return undefined;
      }

      const accent =
        lane.colorIndex >= 0 ? getSwatch(lane.colorIndex).accent : undefined;
      const id = `${kind.idPrefix}-${crypto.randomUUID()}`;
      const options: SyntheticClipOptions = {
        id,
        laneId,
        startQ,
        durationQ,
        bpm,
        tint: FILL_CLIP_TINT,
        accent: accent ?? FILL_CLIP_ACCENT,
      };
      const committed = dispatchProject({
        type: "commit",
        label: kind.label,
        updater: (current) =>
          patchProjectState(current, kind.add(current, options, accent)),
      });
      if (!committed) {
        return undefined;
      }
      setPendingSelection(null);
      setSelectedClipId(id);
      setStatus(kind.status(lane.name));
      return id;
    },
    [
      bpm,
      dispatchProject,
      lanes,
      setPendingSelection,
      setSelectedClipId,
      setStatus,
    ],
  );

  const insertFillClip = useCallback(
    (laneId: string, startQ: number, durationQ: number) =>
      insertLaneClip(FILL_CLIP, laneId, startQ, durationQ),
    [insertLaneClip],
  );

  const insertTextClip = useCallback(
    (laneId: string, startQ: number, durationQ: number) =>
      insertLaneClip(TEXT_CLIP, laneId, startQ, durationQ),
    [insertLaneClip],
  );

  // Selecting the FX clip opens the FX panel's Clip section ready for its
  // first effect.
  const insertFxClip = useCallback(
    (laneId: string, startQ: number, durationQ: number) =>
      insertLaneClip(FX_CLIP, laneId, startQ, durationQ),
    [insertLaneClip],
  );

  return { insertFillClip, insertTextClip, insertFxClip };
}
