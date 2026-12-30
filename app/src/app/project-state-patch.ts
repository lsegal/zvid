// Applying a patch to the project state, along with what the patch takes
// with it: effect stacks, Retime anchors and mappings of things it removed.

import { pruneDefaultGain } from "../default-gain.ts";
import {
  clipEffectTrackId,
  copyClipEffects,
  pruneClipEffects,
  pruneExcludedLayers,
  pruneMaskTargets,
  pruneSourceEffects,
  sourceClipEffectTrackId,
} from "../fx-stack.ts";
import { pruneKeyMappings } from "../key-map.ts";
import { pruneMidiMappings } from "../midi-map.ts";
import { fitSourceSpansToMedia } from "../project-state-compat.ts";
import { splitOffParentId } from "../range-edit.ts";
import { pruneRetimeAnchors } from "../retime-anchor.ts";
import type { ProjectState } from "./types.ts";

type Patch = Partial<ProjectState>;
type Effects = ProjectState["effects"];

// `patch` with its effects (or the current ones) passed through `prune`,
// unchanged when `prune` changes nothing.
function pruneEffects(
  current: ProjectState,
  patch: Patch,
  prune: (effects: Effects) => Effects,
): Patch {
  const effects = patch.effects ?? current.effects;
  const pruned = prune(effects);
  return pruned === effects ? patch : { ...patch, effects: pruned };
}

// A clip split off from one a clip landed inside (see `resolveClipOverlaps`)
// gets a copy of that clip's stack, unless the patch already gave it one: a
// fill keeps its color and a text clip its text on both sides.
function copySplitOffClipEffects(current: ProjectState, patch: Patch) {
  const { clips } = patch;
  if (!clips) {
    return patch;
  }
  const currentIds = new Set(current.clips.map((clip) => clip.id));
  const copies: Array<[string, string]> = [];
  for (const { id } of clips) {
    if (currentIds.has(id)) {
      continue;
    }
    let parentId = splitOffParentId(id);
    while (parentId !== null && !currentIds.has(parentId)) {
      parentId = splitOffParentId(parentId);
    }
    if (parentId !== null) {
      copies.push([parentId, id]);
    }
  }
  if (!copies.length) {
    return patch;
  }
  const effects = patch.effects ?? current.effects;
  const stacked = new Set(effects.map((effect) => effect.trackId));
  const missing = copies.filter(
    ([, id]) => !stacked.has(clipEffectTrackId(id)),
  );
  return pruneEffects(current, patch, (next) =>
    missing.length ? copyClipEffects(next, missing) : next,
  );
}

// Clips that are gone take their own effect stacks with them.
function pruneGoneClipEffects(current: ProjectState, patch: Patch) {
  const { clips } = patch;
  if (!clips) {
    return patch;
  }
  return pruneEffects(current, patch, (effects) =>
    pruneClipEffects(effects, clips),
  );
}

// So do source tracks and source clips, such as a span an overlap
// removed.
function pruneGoneSourceEffects(current: ProjectState, patch: Patch) {
  if (!patch.sourceTracks && !patch.sourceSpans) {
    return patch;
  }
  return pruneEffects(current, patch, (effects) =>
    pruneSourceEffects(
      effects,
      patch.sourceTracks ?? current.sourceTracks,
      patch.sourceSpans ?? current.sourceSpans,
    ),
  );
}

// An Order never excludes a layer that is gone, and a Mask never targets
// one, such as one pasted after the layer was deleted, since a new layer
// can reuse the id.
function pruneGoneLayerReferences(current: ProjectState, patch: Patch) {
  if (!patch.lanes && !patch.effects) {
    return patch;
  }
  const laneIds = (patch.lanes ?? current.lanes).map((lane) => lane.id);
  return pruneEffects(current, patch, (effects) =>
    pruneMaskTargets(pruneExcludedLayers(effects, laneIds), laneIds),
  );
}

// Media read since an older session opened drops the Gain the open gave
// its clips when it has no sound, in the same change, so it is no undo
// step of its own.
function pruneSilentDefaultGain(current: ProjectState, patch: Patch) {
  const { mediaItems } = patch;
  if (!mediaItems) {
    return patch;
  }
  return pruneEffects(current, patch, (effects) =>
    pruneDefaultGain(
      effects,
      {
        clips: patch.clips ?? current.clips,
        sourceSpans: patch.sourceSpans ?? current.sourceSpans,
      },
      mediaItems,
    ),
  );
}

// A clip made from an old session's main audio takes its file's length
// once analysis reports it.
function fitMainAudioSpans(current: ProjectState, patch: Patch) {
  if (!patch.mediaItems) {
    return patch;
  }
  const sourceSpans = patch.sourceSpans ?? current.sourceSpans;
  const fitted = fitSourceSpansToMedia(sourceSpans, patch.mediaItems);
  return fitted === sourceSpans ? patch : { ...patch, sourceSpans: fitted };
}

// A clip keeps the Retime anchor a split or trim gave it only while its
// stack has a Retime.
function pruneUnusedRetimeAnchors(current: ProjectState, patch: Patch) {
  if (!patch.clips && !patch.sourceSpans && !patch.effects) {
    return patch;
  }
  let next = patch;
  const effects = next.effects ?? current.effects;
  const clips = next.clips ?? current.clips;
  const anchored = pruneRetimeAnchors(clips, effects, clipEffectTrackId);
  if (anchored !== clips) {
    next = { ...next, clips: anchored };
  }
  const sourceSpans = next.sourceSpans ?? current.sourceSpans;
  const anchoredSpans = pruneRetimeAnchors(
    sourceSpans,
    effects,
    sourceClipEffectTrackId,
  );
  if (anchoredSpans !== sourceSpans) {
    next = { ...next, sourceSpans: anchoredSpans };
  }
  return next;
}

// And effects that are gone take their mapped keys with them.
function pruneGoneMappings(current: ProjectState, patch: Patch) {
  const { effects } = patch;
  if (!effects) {
    return patch;
  }
  let next = patch;
  const keyMappings =
    "keyMappings" in next ? next.keyMappings : current.keyMappings;
  const pruned = pruneKeyMappings(keyMappings, effects);
  if (pruned !== keyMappings) {
    next = { ...next, keyMappings: pruned };
  }
  const midiMappings =
    "midiMappings" in next ? next.midiMappings : current.midiMappings;
  const prunedMidi = pruneMidiMappings(midiMappings, effects);
  if (prunedMidi !== midiMappings) {
    next = { ...next, midiMappings: prunedMidi };
  }
  return next;
}

// Applied in order, each to the patch the one before it returned.
const PATCH_STEPS = [
  copySplitOffClipEffects,
  pruneGoneClipEffects,
  pruneGoneSourceEffects,
  pruneGoneLayerReferences,
  pruneSilentDefaultGain,
  fitMainAudioSpans,
  pruneUnusedRetimeAnchors,
  pruneGoneMappings,
];

export function patchProjectState(
  current: ProjectState,
  patch: Partial<ProjectState>,
) {
  const fullPatch = PATCH_STEPS.reduce(
    (next, step) => step(current, next),
    patch,
  );

  let changed = false;
  const next = { ...current };

  for (const [rawKey, value] of Object.entries(fullPatch) as Array<
    [keyof ProjectState, ProjectState[keyof ProjectState]]
  >) {
    if (Object.is(current[rawKey], value)) {
      continue;
    }

    changed = true;
    (next as ProjectState)[rawKey] = value as never;
  }

  return changed ? next : current;
}
