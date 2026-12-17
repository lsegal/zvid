import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useRef,
} from "react";
import {
  type ClipClipboard,
  canPasteOntoLayer,
  withClipStacks,
} from "../app/clip-ops.ts";
import { isMultiClipboard } from "../app/multi-selection.ts";
import { patchProjectState } from "../app/session-project.ts";
import { getClipEndQ, getSelectionEndQ } from "../app/timeline-math.ts";
import type {
  ArrangementClip,
  Lane,
  ProjectState,
  SourceSpan,
  TimelineSelection,
} from "../app/types.ts";
import { canSplitAt, resolvePasteLaneId } from "../clip-menu.ts";
import type { SessionEffect } from "../fx-stack";
import type { ProjectHistoryAction } from "../project-history";
import { copyClip, copyRange } from "../range-edit.ts";
import { createSourceSpanCopyActions } from "./useClipActions-source-spans.ts";
import {
  duplicateClipUpdater,
  pasteClipboardUpdater,
  removeSelectionRangeUpdater,
  splitClipUpdater,
} from "./useClipActions-updaters.ts";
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
      updater: removeSelectionRangeUpdater(selection, splitClipId),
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
      updater: pasteClipboardUpdater({
        clipboard,
        laneId: pasteLaneId,
        atQ: pasteQ,
        clipIds: pastedClipIds,
      }),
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
    const splitQ = playheadQRef.current;
    if (!canSplitAt(clip.startQ, getClipEndQ(clip, bpm), splitQ)) {
      setStatus(`Move the playhead inside ${clip.label} to split it.`);
      return;
    }

    const splitClipId = `window-${crypto.randomUUID()}`;
    const committed = dispatchProject({
      type: "commit",
      label: "Split clip",
      updater: splitClipUpdater(clip.id, splitQ, splitClipId),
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
      updater: duplicateClipUpdater(clip.id, duplicatedClipId),
    });
    if (!committed) {
      return;
    }
    setSelectedClipId(duplicatedClipId);
    setPendingSelection(null);
    setStatus(`Duplicated ${clip.label}.`);
  }

  const { copySourceSpan, copySourceSpanToLayer } = createSourceSpanCopyActions(
    {
      addSourceSpanToArrangement,
      bpm,
      clipClipboardRef,
      clips,
      commitProjectChange,
      createSourceSpanClip,
      effects,
      lanes,
      multi,
      setPendingSelection,
      setSelectedClipId,
      setStatus,
    },
  );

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
