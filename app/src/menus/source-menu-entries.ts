// Entries for the source clip and source track lane right-click menus.
import { getClipEndQ } from "../app/timeline-math.ts";
import type { SourceSpan } from "../app/types.ts";
import { canSplitAt } from "../clip-menu.ts";
import {
  hasSourceClipsToPaste,
  snapMidiClipStartQ,
} from "../source-clip-edits.ts";
import type { MenusInputs } from "./menus-inputs.ts";
import { buildSourceLaneMenuEntries } from "./source-lane-menu.ts";
import { buildSourceSpanMenuEntries } from "./source-span-menu.ts";

export function createSourceMenuEntries({
  barLength,
  bpm,
  clipClipboardRef,
  copySourceSpanToLayer,
  lanes,
  playheadQRef,
  selectedSourceSpan,
  shortcutLabels,
  snapEnabled,
  snapUnit,
  sourceClipActions,
  sourceSpans,
  sourceTracksLocked,
}: MenusInputs) {
  function getSourceSpanMenuEntries(span: SourceSpan) {
    const withSpan = (action: (span: SourceSpan) => void) => () => action(span);
    return buildSourceSpanMenuEntries({
      lanes,
      mac: shortcutLabels.mac,
      canPaste: hasSourceClipsToPaste(clipClipboardRef.current),
      canSplit: canSplitAt(
        span.startQ,
        getClipEndQ(span, bpm),
        playheadQRef.current,
      ),
      locked: sourceTracksLocked,
      actions: {
        jumpToStart: withSpan(sourceClipActions.jumpToStart),
        cut: withSpan(sourceClipActions.cut),
        copy: withSpan(sourceClipActions.copy),
        paste: withSpan(sourceClipActions.paste),
        duplicate: withSpan(sourceClipActions.duplicate),
        split: withSpan(sourceClipActions.split),
        remove: withSpan(sourceClipActions.remove),
      },
      copyToLayer: (target) => copySourceSpanToLayer(span, target),
    });
  }

  // Paste goes into the track and Add MIDI Clip places a clip of up to a bar
  // where the menu was right-clicked open, snapped like a drop but kept in
  // the empty gap there, or at the playhead when the keyboard opened it;
  // the other entries act on its selected source clip.
  function getSourceLaneMenuEntries(trackId: string, pointerQ?: number) {
    const span =
      selectedSourceSpan?.sourceTrackId === trackId
        ? selectedSourceSpan
        : undefined;
    const withSpan = (action: (span: SourceSpan) => void) => () => {
      if (span) {
        action(span);
      }
    };
    return buildSourceLaneMenuEntries({
      hasClip: Boolean(span),
      canPaste: hasSourceClipsToPaste(clipClipboardRef.current),
      canSplit: span
        ? canSplitAt(span.startQ, getClipEndQ(span, bpm), playheadQRef.current)
        : false,
      mac: shortcutLabels.mac,
      locked: sourceTracksLocked,
      actions: {
        jumpToStart: withSpan(sourceClipActions.jumpToStart),
        cut: withSpan(sourceClipActions.cut),
        copy: withSpan(sourceClipActions.copy),
        paste: () => sourceClipActions.paste({ sourceTrackId: trackId }),
        duplicate: withSpan(sourceClipActions.duplicate),
        split: withSpan(sourceClipActions.split),
        remove: withSpan(sourceClipActions.remove),
      },
      addMidiClip: () =>
        sourceClipActions.addMidiClip(
          trackId,
          snapMidiClipStartQ(
            { bpm, sourceSpans },
            trackId,
            pointerQ ?? playheadQRef.current,
            snapUnit,
            snapEnabled,
          ),
          barLength,
        ),
    });
  }

  return { getSourceSpanMenuEntries, getSourceLaneMenuEntries };
}
