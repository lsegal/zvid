// A layer's effect stack is the ordered subset of the project's `effects`
// array that shares one `trackId` (a Layer id, a clip's `clip:<clipId>`, a
// source track's `source-track:<id>`, a source clip's `source-clip:<id>` or
// GLOBAL_EFFECT_TRACK_ID). Array order is stack order. The helpers are pure: each returns a new
// `effects` array, or the same array when nothing changed so history
// commits can skip no-op edits.
//
// The stack lives in `fx/stack/`, one module per concern; this module
// re-exports it so callers keep one import path.

export { pruneMaskTargets } from "./fx/effects/mask/mask.ts";
export {
  clipEffectTrackId,
  copyClipEffects,
  copyEffectStacks,
  GLOBAL_EFFECT_TRACK_ID,
  getEffectClipId,
  getEffectSourceSpanId,
  getEffectSourceTrackId,
  getTrackGroup,
  previewDuplicateClipEffects,
  pruneClipEffects,
  pruneSourceEffects,
  renameClipEffectTracks,
  renameSourceClipEffectTracks,
  sourceClipEffectTrackId,
  sourceTrackEffectTrackId,
} from "./fx/stack/clip-stacks.ts";
export {
  mapSessionEffectsToDevices,
  ORDER_RUNS_FIRST_NOTE,
} from "./fx/stack/devices.ts";
export {
  type FxClip,
  type FxLayer,
  getRenderedEffects,
  isContentEffectName,
  isLayerFxEnabled,
  isLayoutEffectName,
  LAYOUT_EFFECT_NAME,
  setLaneFxEnabled,
} from "./fx/stack/layer-fx.ts";
export {
  addEffect,
  copyLayerExclusions,
  createEffect,
  duplicateEffect,
  effectHistoryLabels,
  ensureGlobalOrder,
  ensureLayerLayouts,
  getEffectDisplayName,
  hasGlobalOrder,
  moveEffect,
  moveEffectToStack,
  pruneExcludedLayers,
  removeEffect,
  resetEffect,
  setEffectAnimation,
  setEffectAnimationEnabled,
  setEffectEnabled,
  setEffectModulation,
  setEffectModulationEnabled,
  setEffectParameter,
} from "./fx/stack/ops.ts";
export { mapEffects } from "./fx/stack/session-mapping.ts";
export {
  canPlaceEffect,
  copyEffect,
  placeEffect,
  removeEffects,
} from "./fx/stack/transfer.ts";
export type {
  EffectParameter,
  FxDevice,
  FxDeviceGroup,
  FxDeviceParameter,
  SessionEffect,
} from "./fx/stack/types.ts";
