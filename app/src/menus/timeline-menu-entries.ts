// Entries for the selection, layer and layer clip right-click menus.
import { canPasteOntoLayer } from "../app/clip-ops.ts";
import { FX_CLIP_BARS, TEXT_CLIP_BARS } from "../app/constants.ts";
import { getClipDurationQ, getClipEndQ } from "../app/timeline-math.ts";
import type { ArrangementClip, Lane, TimelineSelection } from "../app/types.ts";
import { getSwatch } from "../app/util.ts";
import { canSplitAt } from "../clip-menu.ts";
import type { ContextMenuEntry } from "../context-menu.ts";
import { addableEffectsFor } from "../fx-chain.ts";
import { isLayerFxEnabled } from "../fx-stack.ts";
import { sourceTrackHasFootage } from "../random-arrangement.ts";
import { hasSourceClipsToPaste } from "../source-clip-edits.ts";
import { buildClipMenuEntries } from "./clip-menu.ts";
import { buildLayerMenuEntries } from "./layer-menu.ts";
import type { MenusInputs } from "./menus-inputs.ts";
import { buildSelectionMenuEntries } from "./selection-menu.ts";

export function createTimelineMenuEntries({
  addLayerFx,
  barLength,
  bpm,
  clipClipboardRef,
  commitPendingSelectionToSourceTrack,
  copyArrangementClip,
  copySelection,
  copySelectionRange,
  cutArrangementClip,
  cutSelection,
  deleteArrangementClip,
  deleteLayer,
  deleteSelection,
  duplicateArrangementClip,
  duplicateLayer,
  insertFillClip,
  insertFxClip,
  insertLayer,
  insertTextClip,
  jumpToClipStart,
  laneStatusById,
  lanes,
  moveLayer,
  pasteArrangementClip,
  playheadQRef,
  setLayerFxEnabled,
  setPendingSelection,
  setRenamingLaneId,
  shortcutLabels,
  sourceClipActions,
  sourceSpans,
  sourceTracks,
  splitArrangementClip,
}: MenusInputs) {
  // Insert Track commits the selection exactly like the track's number key,
  // and Insert Fill Clip covers it with a fill clip.
  function getSelectionMenuEntries(selection: TimelineSelection) {
    const endQ = selection.startQ + selection.durationQ;
    return buildSelectionMenuEntries({
      tracks: sourceTracks.map((track) => ({
        id: track.id,
        name: track.name,
        color: getSwatch(track.colorIndex).accent,
        hasFootage: sourceTrackHasFootage(
          sourceSpans,
          (span) => span.startQ + getClipDurationQ(span, bpm),
          track.id,
          selection.startQ,
          endQ,
        ),
      })),
      clipboard: {
        mac: shortcutLabels.mac,
        hasContent: copySelectionRange(selection).fragments.length > 0,
        cut: () => cutSelection(selection),
        copy: () => copySelection(selection),
        remove: () => deleteSelection(selection),
      },
      insertTrack: commitPendingSelectionToSourceTrack,
      insertFill: () =>
        insertFillClip(selection.laneId, selection.startQ, selection.durationQ),
      insertText: () =>
        insertTextClip(selection.laneId, selection.startQ, selection.durationQ),
      insertFx: () =>
        insertFxClip(selection.laneId, selection.startQ, selection.durationQ),
      clear: () => setPendingSelection(null),
    });
  }

  function getLayerMenuEntries(lane: Lane) {
    const fxEnabled = isLayerFxEnabled(lane);
    return buildLayerMenuEntries({
      lanes,
      laneId: lane.id,
      fxEnabled,
      effectCount: laneStatusById.get(lane.id)?.effectCount ?? 0,
      effects: addableEffectsFor("layer"),
      actions: {
        rename: () => setRenamingLaneId(lane.id),
        duplicate: () => duplicateLayer(lane),
        remove: () => deleteLayer(lane),
        toggleFx: () => setLayerFxEnabled(lane.id, !fxEnabled),
        addFx: (effectName) => addLayerFx(lane.id, effectName),
        insertText: () =>
          insertTextClip(
            lane.id,
            playheadQRef.current,
            TEXT_CLIP_BARS * barLength,
          ),
        insertFx: () =>
          insertFxClip(lane.id, playheadQRef.current, FX_CLIP_BARS * barLength),
        insertAbove: () => insertLayer(lane.id, "above"),
        insertBelow: () => insertLayer(lane.id, "below"),
        moveUp: () => moveLayer(lane, -1),
        moveDown: () => moveLayer(lane, 1),
      },
    });
  }

  // The clip menu, or the empty lane space menu without a clip. Paste goes on
  // `pasteLaneId`, or on the selected layer when it is undefined, or into
  // source track `pasteSourceTrackId` at the playhead when that is given.
  function getArrangementClipEntries(
    clip: ArrangementClip | undefined,
    pasteLaneId: string | undefined,
    pasteSourceTrackId?: string,
  ): ContextMenuEntry[] {
    const withClip = (action: (clip: ArrangementClip) => void) => () => {
      if (clip) {
        action(clip);
      }
    };
    return buildClipMenuEntries({
      hasClip: Boolean(clip),
      canPaste: pasteSourceTrackId
        ? hasSourceClipsToPaste(clipClipboardRef.current)
        : canPasteOntoLayer(clipClipboardRef.current),
      canSplit: clip
        ? canSplitAt(clip.startQ, getClipEndQ(clip, bpm), playheadQRef.current)
        : false,
      mac: shortcutLabels.mac,
      actions: {
        jumpToStart: withClip((clip) => jumpToClipStart(clip.id)),
        cut: withClip(cutArrangementClip),
        copy: withClip(copyArrangementClip),
        paste: () =>
          pasteSourceTrackId
            ? sourceClipActions.paste({ sourceTrackId: pasteSourceTrackId })
            : pasteArrangementClip(pasteLaneId),
        duplicate: withClip(duplicateArrangementClip),
        split: withClip(splitArrangementClip),
        remove: withClip(deleteArrangementClip),
      },
    });
  }

  return {
    getSelectionMenuEntries,
    getLayerMenuEntries,
    getArrangementClipEntries,
  };
}
