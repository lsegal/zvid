import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useRef,
} from "react";
import {
  type ClipClipboard,
  canPasteOntoLayer,
  duplicateClip,
  withClipStacks,
} from "../app/clip-ops.ts";
import { isMultiClipboard } from "../app/multi-selection.ts";
import { patchProjectState } from "../app/session-project.ts";
import {
  getClipDurationQ,
  getClipEndQ,
  getSelectionEndQ,
} from "../app/timeline-math.ts";
import type {
  ArrangementClip,
  Lane,
  ProjectState,
  SourceSpan,
  TimelineSelection,
} from "../app/types.ts";
import { getNextLaneNumber } from "../app/util.ts";
import {
  type CopyToLayerTarget,
  canSplitAt,
  copyClipToLayer,
  resolvePasteLaneId,
} from "../clip-menu.ts";
import { addDefaultGain } from "../default-gain.ts";
import {
  copyClipEffects,
  ensureLayerLayouts,
  type SessionEffect,
  sourceClipEffectTrackId,
} from "../fx-stack";
import { createLaneId } from "../lanes";
import type { ProjectHistoryAction } from "../project-history";
import {
  copyClip,
  copyRange,
  pasteClipboard,
  removeRangeFromLane,
  resolveClipOverlaps,
  withWindowTiming,
} from "../range-edit.ts";
import type { MultiSelectionActions } from "./useMultiSelectionActions.ts";

export type ClipActionsInputs = {
  addSourceSpanToArrangement: (sourceSpan: SourceSpan) => void;
  bpm: number;
  clipClipboardRef: RefObject<ClipClipboard | null>;
  clips: ArrangementClip[];
  // Both return false when a read-only tab refused the edit.
  commitProjectChange: (
    label: string,
    updater: (current: ProjectState) => ProjectState,
  ) => boolean;
  createSourceSpanClip: (
    span: SourceSpan,
    laneId: string,
  ) => ArrangementClip | null;
  dispatchProject: (action: ProjectHistoryAction<ProjectState>) => boolean;
  effects: SessionEffect[];
  lanes: Lane[];
  multi: MultiSelectionActions;
  playheadQRef: RefObject<number>;
  selectedClip: ArrangementClip | undefined;
  selectedLaneId: string | undefined;
  setPendingSelection: Dispatch<SetStateAction<TimelineSelection | null>>;
  setSelectedClipId: Dispatch<SetStateAction<string | undefined>>;
  setStatus: Dispatch<SetStateAction<string>>;
  timelineClips: ArrangementClip[];
};

// Copy, cut, paste, split, duplicate and delete for arrangement clips and range
// selections, and copying source clips (see useSourceClipActions for the
// rest of theirs).
export function useClipActions({
  addSourceSpanToArrangement,
  bpm,
  clipClipboardRef,
  clips,
  commitProjectChange,
  createSourceSpanClip,
  dispatchProject,
  effects,
  lanes,
  multi,
  playheadQRef,
  selectedClip,
  selectedLaneId,
  setPendingSelection,
  setSelectedClipId,
  setStatus,
  timelineClips,
}: ClipActionsInputs) {
  // Clipboard and edit actions shared by the keyboard shortcuts and the clip
  // menus. Each is one undo step. A clip that is one of several selected
  // copies, cuts, deletes or duplicates the whole selection.
  const isMulti = (clip: ArrangementClip) =>
    multi.covers({ kind: "clip", id: clip.id });

  function copyArrangementClip(clip: ArrangementClip) {
    if (isMulti(clip)) {
      multi.copy();
      return;
    }
    clipClipboardRef.current = withClipStacks(copyClip(clip, bpm), effects);
    setStatus(`Copied ${clip.label}.`);
  }

  // Returns false when a read-only tab refused the edit.
  function removeArrangementClip(clip: ArrangementClip, label: string) {
    const nextSelectedClipId =
      timelineClips.find(
        (item) => item.id !== clip.id && item.laneId === clip.laneId,
      )?.id ?? timelineClips.find((item) => item.id !== clip.id)?.id;

    const committed = dispatchProject({
      type: "commit",
      label,
      updater: (current) =>
        patchProjectState(current, {
          clips: current.clips.filter((item) => item.id !== clip.id),
        }),
    });
    if (!committed) {
      return false;
    }
    setSelectedClipId(nextSelectedClipId);
    setPendingSelection(null);
    return true;
  }

  function cutArrangementClip(clip: ArrangementClip) {
    if (isMulti(clip)) {
      multi.cut();
      return;
    }
    const copied = withClipStacks(copyClip(clip, bpm), effects);
    if (!removeArrangementClip(clip, "Cut clip")) {
      return;
    }
    clipClipboardRef.current = copied;
    setStatus(`Cut ${clip.label}.`);
  }

  function deleteArrangementClip(clip: ArrangementClip) {
    if (isMulti(clip)) {
      multi.remove();
      return;
    }
    if (!removeArrangementClip(clip, "Delete clip")) {
      return;
    }
    setStatus(`Deleted ${clip.label}.`);
  }

  // With a selection, Cut, Copy and Delete act on its span on its layer only.
  // The selection stays, showing what they acted on.
  function copySelectionRange(selection: TimelineSelection) {
    return withClipStacks(
      copyRange(
        timelineClips,
        selection.laneId,
        selection.startQ,
        getSelectionEndQ(selection),
        bpm,
      ),
      effects,
    );
  }

  // Returns false when a read-only tab refused the edit.
  function removeSelectionRange(selection: TimelineSelection, label: string) {
    const splitClipId = `window-${crypto.randomUUID()}`;
    return dispatchProject({
      type: "commit",
      label,
      updater: (current) => {
        const splitClipIds = [splitClipId];
        // A clip split around the range gives its right piece a copy of
        // its stack.
        const copies: Array<[string, string]> = [];
        const clips = removeRangeFromLane(
          current.clips,
          selection.laneId,
          selection.startQ,
          getSelectionEndQ(selection),
          current.bpm,
          (source) => {
            const id = splitClipIds.shift() ?? `window-${crypto.randomUUID()}`;
            copies.push([source.id, id]);
            return id;
          },
        );
        return patchProjectState(current, {
          clips,
          effects: copyClipEffects(current.effects, copies),
        });
      },
    });
  }

  function copySelection(selection: TimelineSelection) {
    const content = copySelectionRange(selection);
    if (!content.fragments.length) {
      setStatus("Nothing in the selection to copy.");
      return;
    }

    clipClipboardRef.current = content;
    setStatus("Copied the selection.");
  }

  function cutSelection(selection: TimelineSelection) {
    const content = copySelectionRange(selection);
    if (!content.fragments.length) {
      setStatus("Nothing in the selection to cut.");
      return;
    }

    if (!removeSelectionRange(selection, "Cut selection")) {
      return;
    }
    clipClipboardRef.current = content;
    setStatus("Cut the selection.");
  }

  function deleteSelection(selection: TimelineSelection) {
    if (!copySelectionRange(selection).fragments.length) {
      return;
    }

    if (!removeSelectionRange(selection, "Delete selection")) {
      return;
    }
    setStatus("Deleted the selection.");
  }

  // Pastes at the playhead on `laneId`, or on the selected layer, keeping the
  // copied pieces' spacing.
  function pasteArrangementClip(laneId?: string) {
    const clipboard = clipClipboardRef.current;
    if (!clipboard) {
      return;
    }
    // Copied clips from several rows go back to their kinds of row, the
    // topmost layer's onto this one.
    if (isMultiClipboard(clipboard)) {
      multi.paste({ laneId: laneId ?? selectedClip?.laneId ?? selectedLaneId });
      return;
    }
    if (!canPasteOntoLayer(clipboard)) {
      setStatus("Only layer clips can be pasted onto a layer.");
      return;
    }

    const [firstFragment] = clipboard.fragments;

    const pasteLaneId =
      laneId ??
      resolvePasteLaneId(
        lanes,
        selectedClip?.laneId,
        selectedLaneId,
        firstFragment.clip.laneId,
      );
    const pastedClipIds = clipboard.fragments.map(
      () => `window-${crypto.randomUUID()}`,
    );
    const pasteQ = playheadQRef.current;
    const committed = dispatchProject({
      type: "commit",
      label: "Paste clip",
      updater: (current) => {
        const ids = [...pastedClipIds];
        const { clips, pasted } = pasteClipboard(
          current.clips,
          clipboard,
          pasteLaneId,
          pasteQ,
          current.bpm,
          () => ids.shift() ?? `window-${crypto.randomUUID()}`,
        );
        // Each pasted clip gets the stack its fragment was copied with.
        return patchProjectState(current, {
          clips,
          effects: copyClipEffects(
            current.effects,
            pasted.map((clip, index) => [
              clipboard.fragments[index].clip.id,
              clip.id,
            ]),
            clipboard.effects,
          ),
        });
      },
    });
    if (!committed) {
      return;
    }
    setSelectedClipId(pastedClipIds[0]);
    setPendingSelection(null);
    setStatus(
      clipboard.fragments.length === 1
        ? `Pasted ${firstFragment.clip.label}.`
        : `Pasted ${clipboard.fragments.length} clips.`,
    );
  }

  function splitArrangementClip(clip: ArrangementClip) {
    const epsilon = 0.0001;
    const splitQ = playheadQRef.current;
    if (!canSplitAt(clip.startQ, getClipEndQ(clip, bpm), splitQ)) {
      setStatus(`Move the playhead inside ${clip.label} to split it.`);
      return;
    }

    const splitClipId = `window-${crypto.randomUUID()}`;
    const committed = dispatchProject({
      type: "commit",
      label: "Split clip",
      updater: (current) => {
        const sourceClip = current.clips.find((item) => item.id === clip.id);
        if (!sourceClip) {
          return current;
        }

        const sourceClipEndQ = getClipEndQ(sourceClip, current.bpm);
        const leftDurationQ = splitQ - sourceClip.startQ;
        const rightDurationQ = sourceClipEndQ - splitQ;
        if (leftDurationQ <= epsilon || rightDurationQ <= epsilon) {
          return current;
        }

        const leftClip = withWindowTiming(
          sourceClip,
          sourceClip.startQ,
          leftDurationQ,
          current.bpm,
        );
        const rightClip = withWindowTiming(
          {
            ...sourceClip,
            id: splitClipId,
          },
          splitQ,
          rightDurationQ,
          current.bpm,
        );

        // Both halves keep the clip's stack.
        return patchProjectState(current, {
          clips: current.clips.flatMap((item) =>
            item.id === sourceClip.id ? [leftClip, rightClip] : [item],
          ),
          effects: copyClipEffects(current.effects, [
            [sourceClip.id, splitClipId],
          ]),
        });
      },
    });
    if (!committed) {
      return;
    }
    setSelectedClipId(splitClipId);
    setPendingSelection(null);
    setStatus(`Split ${clip.label} at the playhead.`);
  }

  function duplicateArrangementClip(clip: ArrangementClip) {
    if (isMulti(clip)) {
      multi.duplicate();
      return;
    }
    const duplicatedClipId = `window-${crypto.randomUUID()}`;
    const committed = dispatchProject({
      type: "commit",
      label: "Duplicate clip",
      updater: (current) => {
        const sourceClip = current.clips.find((item) => item.id === clip.id);
        if (!sourceClip) {
          return current;
        }

        const duplicatedClip = duplicateClip(
          sourceClip,
          current.bpm,
          duplicatedClipId,
        );
        return patchProjectState(current, {
          clips: resolveClipOverlaps(
            [...current.clips, duplicatedClip],
            duplicatedClip,
            current.bpm,
          ),
          effects: copyClipEffects(current.effects, [
            [sourceClip.id, duplicatedClipId],
          ]),
        });
      },
    });
    if (!committed) {
      return;
    }
    setSelectedClipId(duplicatedClipId);
    setPendingSelection(null);
    setStatus(`Duplicated ${clip.label}.`);
  }

  // A copied source clip pastes only into a source track, as the source clip
  // with its stack.
  function copySourceSpan(span: SourceSpan) {
    if (multi.covers({ kind: "span", id: span.id })) {
      multi.copy();
      return;
    }
    const stackId = sourceClipEffectTrackId(span.id);
    clipClipboardRef.current = {
      fragments: [],
      durationQ: getClipDurationQ(span, bpm),
      sourceSpan: { ...span },
      effects: effects.filter((effect) => effect.trackId === stackId),
    };
    setStatus(`Copied ${span.label}.`);
  }

  function copySourceSpanToLayer(span: SourceSpan, target: CopyToLayerTarget) {
    if (target.kind === "auto") {
      addSourceSpanToArrangement(span);
      return;
    }

    const clip = createSourceSpanClip(span, "");
    if (!clip) {
      return;
    }

    const result = copyClipToLayer(
      target,
      lanes,
      clips,
      clip,
      () => ({
        id: createLaneId(lanes),
        name: `Layer ${getNextLaneNumber(lanes)}`,
        colorIndex: -1,
      }),
      (nextClips, placed) => resolveClipOverlaps(nextClips, placed, bpm),
    );
    if (!result) {
      setStatus("That layer no longer exists.");
      return;
    }

    const committed = commitProjectChange("Copy clip to layer", (current) =>
      patchProjectState(current, {
        lanes: result.lanes,
        clips: result.clips,
        effects: addDefaultGain(
          result.createdLane
            ? ensureLayerLayouts(current.effects, [result.lane.id])
            : current.effects,
          { clips: [result.clip] },
          current.mediaItems,
        ),
      }),
    );
    if (!committed) {
      return;
    }
    setPendingSelection(null);
    setSelectedClipId(result.clip.id);
    setStatus(`Copied ${clip.label} to ${result.lane.name}.`);
  }

  const clipActions = {
    copy: copyArrangementClip,
    cut: cutArrangementClip,
    paste: pasteArrangementClip,
    split: splitArrangementClip,
    duplicate: duplicateArrangementClip,
    remove: deleteArrangementClip,
    copySelection,
    cutSelection,
    deleteSelection,
  };
  // The keyboard shortcuts read the latest actions without re-subscribing.
  const clipActionsRef = useRef(clipActions);
  clipActionsRef.current = clipActions;

  return {
    copyArrangementClip,
    cutArrangementClip,
    deleteArrangementClip,
    copySelectionRange,
    copySelection,
    cutSelection,
    deleteSelection,
    pasteArrangementClip,
    splitArrangementClip,
    duplicateArrangementClip,
    copySourceSpan,
    copySourceSpanToLayer,
    clipActions,
    clipActionsRef,
  };
}
