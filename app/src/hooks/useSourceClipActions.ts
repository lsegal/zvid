import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useRef,
} from "react";
import type { ClipClipboard } from "../app/clip-ops.ts";
import { isMultiClipboard } from "../app/multi-selection.ts";
import { patchProjectState } from "../app/session-project.ts";
import {
  type SourceSelection,
  selectSourceSpan,
  selectSourceTrack,
} from "../app/source-selection.ts";
import { getClipEndQ } from "../app/timeline-math.ts";
import type { ProjectState, SourceSpan } from "../app/types.ts";
import { canSplitAt } from "../clip-menu.ts";
import {
  canPasteIntoSourceTrack,
  createMidiClip,
  deleteSourceSpan,
  duplicateSourceSpan,
  fitMidiClipDurationQ,
  pasteIntoSourceTrack,
  type SourceClipPatch,
  splitSourceSpan,
} from "../source-clip-edits.ts";
import { SOURCE_TRACKS_LOCKED_TITLE } from "../source-tracks-section.ts";
import type { MultiSelectionActions } from "./useMultiSelectionActions.ts";

export type SourceClipActionsInputs = {
  bpm: number;
  clipClipboardRef: RefObject<ClipClipboard | null>;
  commitProjectChange: (
    label: string,
    updater: (current: ProjectState) => ProjectState,
  ) => boolean;
  copySourceSpan: (span: SourceSpan) => void;
  jumpPlayheadTo: (startQ: number) => void;
  multi: MultiSelectionActions;
  playheadQRef: RefObject<number>;
  selectSource: (selection: SourceSelection | undefined) => void;
  setStatus: Dispatch<SetStateAction<string>>;
  sourceSpans: SourceSpan[];
  sourceTracksLocked: boolean;
};

const newSourceSpanId = () => `source-span-${crypto.randomUUID()}`;

// The source clip menu's and keyboard shortcuts' actions, like the layer
// clip ones within the clip's source track. Each edit is one undo step.
// While the source tracks are locked, edits that change their timing or
// content do nothing; Jump to start and Copy still work.
export function useSourceClipActions({
  bpm,
  clipClipboardRef,
  commitProjectChange,
  copySourceSpan,
  jumpPlayheadTo,
  multi,
  playheadQRef,
  selectSource,
  setStatus,
  sourceSpans,
  sourceTracksLocked,
}: SourceClipActionsInputs) {
  // Commits `edit` unless the source tracks are locked; false when locked or
  // when a read-only tab refused it.
  // The store applies it later, against the project as it is then.
  function commitEdit(
    label: string,
    edit: (current: ProjectState) => SourceClipPatch | undefined,
  ) {
    if (sourceTracksLocked) {
      setStatus(`${SOURCE_TRACKS_LOCKED_TITLE}.`);
      return false;
    }

    return commitProjectChange(label, (current) => {
      const patch = edit(current);
      return patch ? patchProjectState(current, patch) : current;
    });
  }

  function jumpToStart(span: SourceSpan) {
    selectSource(selectSourceSpan(span));
    jumpPlayheadTo(span.startQ);
  }

  function removeSourceSpan(span: SourceSpan, label: string) {
    const removed = commitEdit(label, (current) =>
      deleteSourceSpan(current, span.id),
    );
    if (removed) {
      selectSource(selectSourceTrack(span.sourceTrackId));
    }
    return removed;
  }

  // A source clip that is one of several selected cuts, deletes or
  // duplicates the whole selection.
  const isMulti = (span: SourceSpan) =>
    multi.covers({ kind: "span", id: span.id });

  function cut(span: SourceSpan) {
    if (isMulti(span)) {
      multi.cut();
      return;
    }
    if (sourceTracksLocked) {
      setStatus(`${SOURCE_TRACKS_LOCKED_TITLE}.`);
      return;
    }

    if (!removeSourceSpan(span, "Cut source clip")) {
      return;
    }
    copySourceSpan(span);
    setStatus(`Cut ${span.label}.`);
  }

  function remove(span: SourceSpan) {
    if (isMulti(span)) {
      multi.remove();
      return;
    }
    if (removeSourceSpan(span, "Delete source clip")) {
      setStatus(`Deleted ${span.label}.`);
    }
  }

  // Pastes into `target`'s source track at `pasteQ`, the playhead unless
  // given, as layer paste does on a layer: the copy at its own length,
  // overwriting what it covers there, selected afterwards.
  function paste(
    target: Pick<SourceSpan, "sourceTrackId">,
    pasteQ = playheadQRef.current,
  ) {
    const clipboard = clipClipboardRef.current;
    // Copied clips from several rows go back to their kinds of row, the
    // topmost source track's into this one.
    if (isMultiClipboard(clipboard)) {
      multi.paste({ sourceTrackId: target.sourceTrackId });
      return;
    }
    if (!canPasteIntoSourceTrack(clipboard)) {
      setStatus("Only source clips can be pasted into a source track.");
      return;
    }

    const { sourceTrackId } = target;
    const id = newSourceSpanId();
    const pasted = commitEdit("Paste source clip", (current) =>
      pasteIntoSourceTrack(current, clipboard, sourceTrackId, pasteQ, () => id),
    );
    if (!pasted) {
      return;
    }

    selectSource(selectSourceSpan({ id, sourceTrackId }));
    setStatus(`Pasted ${clipboard.sourceSpan.label}.`);
  }

  // Places an empty MIDI clip up to `maxDurationQ` long in source track
  // `sourceTrackId` at `startQ`, ending where the next clip begins, selected
  // afterwards so the piano roll shows. Does nothing inside a clip.
  function addMidiClip(
    sourceTrackId: string,
    startQ: number,
    maxDurationQ: number,
  ) {
    const fits =
      fitMidiClipDurationQ(
        { bpm, sourceSpans },
        sourceTrackId,
        startQ,
        maxDurationQ,
      ) > 0;
    if (!fits) {
      setStatus("A MIDI clip can't start inside another clip.");
      return;
    }

    const id = newSourceSpanId();
    if (
      commitEdit("Add MIDI Clip", (current) =>
        createMidiClip(current, sourceTrackId, startQ, maxDurationQ, id),
      )
    ) {
      selectSource(selectSourceSpan({ id, sourceTrackId }));
      setStatus("Added a MIDI clip.");
    }
  }

  function duplicate(span: SourceSpan) {
    if (isMulti(span)) {
      multi.duplicate();
      return;
    }
    const id = newSourceSpanId();
    if (
      commitEdit("Duplicate source clip", (current) =>
        duplicateSourceSpan(current, span.id, id),
      )
    ) {
      selectSource(selectSourceSpan({ id, sourceTrackId: span.sourceTrackId }));
      setStatus(`Duplicated ${span.label}.`);
    }
  }

  function split(span: SourceSpan) {
    const splitQ = playheadQRef.current;
    if (!canSplitAt(span.startQ, getClipEndQ(span, bpm), splitQ)) {
      setStatus(`Move the playhead inside ${span.label} to split it.`);
      return;
    }

    const id = newSourceSpanId();
    if (
      commitEdit("Split source clip", (current) =>
        splitSourceSpan(current, span.id, splitQ, id),
      )
    ) {
      selectSource(selectSourceSpan({ id, sourceTrackId: span.sourceTrackId }));
      setStatus(`Split ${span.label} at the playhead.`);
    }
  }

  const sourceClipActions = {
    jumpToStart,
    cut,
    copy: copySourceSpan,
    paste,
    duplicate,
    split,
    remove,
    addMidiClip,
  };
  // The keyboard shortcuts read the latest actions without re-subscribing.
  const sourceClipActionsRef = useRef(sourceClipActions);
  sourceClipActionsRef.current = sourceClipActions;

  return { sourceClipActions, sourceClipActionsRef };
}
