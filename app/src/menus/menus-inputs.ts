// What useMenus needs from the app: the selection, the timeline's state and
// the actions its menus' entries run.
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { ClipClipboard } from "../app/clip-ops.ts";
import type { getShortcutLabels } from "../app/shortcut-labels.ts";
import type { SourceSelection } from "../app/source-selection.ts";
import type {
  ArrangementClip,
  ClipMenuState,
  Lane,
  SourceSpan,
  SourceTrack,
  TimelineSelection,
} from "../app/types.ts";
import type { useClipActions } from "../hooks/useClipActions.ts";
import type { useClipInsertion } from "../hooks/useClipInsertion.ts";
import type { useFxEditing } from "../hooks/useFxEditing.ts";
import type { useLayerActions } from "../hooks/useLayerActions.ts";
import type { usePlayback } from "../hooks/usePlayback.ts";
import type { useSourceClipActions } from "../hooks/useSourceClipActions.ts";
import type { useSourceTrackActions } from "../hooks/useSourceTrackActions.ts";

type ClipActions = ReturnType<typeof useClipActions>;
type ClipInsertion = ReturnType<typeof useClipInsertion>;
type LayerActions = ReturnType<typeof useLayerActions>;
type SourceTrackActions = ReturnType<typeof useSourceTrackActions>;

export type MenusInputs = Pick<
  ClipActions,
  | "copyArrangementClip"
  | "cutArrangementClip"
  | "deleteArrangementClip"
  | "copySelectionRange"
  | "copySelection"
  | "cutSelection"
  | "deleteSelection"
  | "pasteArrangementClip"
  | "splitArrangementClip"
  | "duplicateArrangementClip"
  | "copySourceSpanToLayer"
> &
  Pick<ReturnType<typeof useSourceClipActions>, "sourceClipActions"> &
  Pick<
    ClipInsertion,
    | "commitPendingSelectionToSourceTrack"
    | "insertFillClip"
    | "insertTextClip"
    | "insertFxClip"
  > &
  Pick<
    LayerActions,
    | "duplicateLayer"
    | "deleteLayer"
    | "insertLayer"
    | "moveLayer"
    | "addLayerFx"
  > &
  Pick<
    SourceTrackActions,
    "duplicateSourceTrack" | "deleteSourceTrack" | "moveSourceTrack"
  > &
  Pick<ReturnType<typeof useFxEditing>, "setLayerFxEnabled"> &
  Pick<ReturnType<typeof usePlayback>, "jumpToClipStart"> & {
    barLength: number;
    bpm: number;
    canRedo: boolean;
    canUndo: boolean;
    clipClipboardRef: RefObject<ClipClipboard | null>;
    fxLaneId: string | undefined;
    // Whether a clip is one of several selected, which its menu acts on.
    isInMultiSelection: (item: {
      kind: "clip" | "span";
      id: string;
    }) => boolean;
    handleRedo: () => void;
    handleUndo: () => void;
    laneStatusById: ReadonlyMap<string, { effectCount: number }>;
    lanes: Lane[];
    pendingSelection: TimelineSelection | null;
    playheadQRef: RefObject<number>;
    quarterPx: number;
    redoLabel: string | undefined;
    refreshAudio: () => void;
    renamingLaneId: string | undefined;
    renamingSourceTrackId: string | undefined;
    selectSource: (selection: SourceSelection) => void;
    selectLaneFromLabel: (laneId: string) => void;
    selectedClip: ArrangementClip | undefined;
    selectedLaneId: string | undefined;
    // The selected source clip, while no layer clip is selected.
    selectedSourceSpan: SourceSpan | undefined;
    selectedSourceTrack: SourceTrack | undefined;
    setClipMenu: Dispatch<SetStateAction<ClipMenuState | null>>;
    setPendingSelection: Dispatch<SetStateAction<TimelineSelection | null>>;
    setRenamingLaneId: Dispatch<SetStateAction<string | undefined>>;
    setRenamingSourceTrackId: Dispatch<SetStateAction<string | undefined>>;
    setSelectedClipId: Dispatch<SetStateAction<string | undefined>>;
    setSelectedLaneId: Dispatch<SetStateAction<string | undefined>>;
    shortcutLabels: ReturnType<typeof getShortcutLabels>;
    snapEnabled: boolean;
    snapUnit: number;
    sourceSpans: SourceSpan[];
    sourceTracks: SourceTrack[];
    sourceTracksLocked: boolean;
    timelineClips: ArrangementClip[];
    timelineScrollRef: RefObject<HTMLDivElement | null>;
    undoLabel: string | undefined;
  };
