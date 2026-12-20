import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useMemo,
} from "react";
import type { ClipClipboard } from "../app/clip-ops.ts";
import { findSelectedSourceTrack } from "../app/source-selection.ts";
import {
  getSessionLengthQ,
  getTimelineContentEndQ,
} from "../app/timeline-math.ts";
import type { ProjectState } from "../app/types.ts";
import type { MediaItem } from "../media";
import { useMenus } from "../menus/useMenus.ts";
import { useKeyboardShortcuts } from "../shortcuts/useKeyboardShortcuts.ts";
import { useSpacePlayback } from "../shortcuts/useSpacePlayback.ts";
import type { createSpaceHold } from "../space-shortcut";
import { useStableHandlers } from "../use-stable-handlers.ts";
import type { AppLayout } from "./useAppLayout.ts";
import { useClipActions } from "./useClipActions.ts";
import { useClipDrag } from "./useClipDrag.ts";
import { useClipInsertion } from "./useClipInsertion.ts";
import type { useFxEditing } from "./useFxEditing.ts";
import type { useFxPanelModel } from "./useFxPanelModel.ts";
import { useKeyMap } from "./useKeyMap.ts";
import { useLayerActions } from "./useLayerActions.ts";
import type { useLoopRegion } from "./useLoopRegion.ts";
import { useMarqueeSelection } from "./useMarqueeSelection.ts";
import type { MediaPreviewModel } from "./useMediaPreview.ts";
import { useMidiDeviceControls } from "./useMidiDeviceControls.ts";
import { useMidiMap } from "./useMidiMap.ts";
import { useMultiSelectionActions } from "./useMultiSelectionActions.ts";
import type { usePlayback } from "./usePlayback.ts";
import type { usePreviewVolume } from "./usePreviewVolume.ts";
import type {
  ProjectStore,
  useProjectHistoryCommands,
} from "./useProjectStore.ts";
import { useSelectionOutsidePress } from "./useSelectionOutsidePress.ts";
import { useSourceClipActions } from "./useSourceClipActions.ts";
import { useSourceSpanDrag } from "./useSourceSpanDrag.ts";
import { useSourceTrackActions } from "./useSourceTrackActions.ts";
import { useTimelineFocusRelease } from "./useTimelineFocusRelease.ts";
import type { LaneStatus } from "./useTimelineLanes.ts";
import type { TimelineSelectionState } from "./useTimelineSelection.ts";
import type { useTimelineViewport } from "./useTimelineViewport.ts";

export type TimelineEditingInputs = {
  project: ProjectState;
  store: Pick<
    ProjectStore,
    | "commitProjectChange"
    | "amendProject"
    | "dispatchProject"
    | "canUndo"
    | "canRedo"
    | "undoLabel"
    | "redoLabel"
    | "playheadQRef"
    | "setPlayheadQ"
    | "isWorkspaceReadOnlyRef"
    | "refuseReadOnlyEdit"
  >;
  selection: Pick<
    TimelineSelectionState,
    | "setDragPreviewClips"
    | "setSelectedClipId"
    | "setClipMenu"
    | "renamingLaneId"
    | "setRenamingLaneId"
    | "selectedLaneId"
    | "setSelectedLaneId"
    | "pendingSelection"
    | "setPendingSelection"
    | "dragState"
    | "setDragState"
    | "timelineDragState"
    | "sourceSpanDrag"
    | "setSourceSpanDrag"
    | "setDragPreviewSourceSpans"
    | "timelineClips"
    | "selectedClip"
    | "selectLaneFromLabel"
    | "focusLaneLabel"
    | "sourceSelection"
    | "selectSource"
    | "selectionItems"
    | "applySelection"
    | "isInMultiSelection"
    | "toggleSelection"
    | "selectionItemsRef"
  >;
  viewport: Pick<
    ReturnType<typeof useTimelineViewport>,
    "barLength" | "beatUnit" | "snapUnit" | "quarterPx" | "totalQuarters"
  > &
    Pick<
      ReturnType<typeof useLoopRegion>,
      "playbackSelection" | "lockPlaybackSelection" | "setLoopRegion"
    >;
  layout: Pick<
    AppLayout,
    | "labelWidth"
    | "isInspectorCollapsed"
    | "toggleInspectorCollapsed"
    | "shortcutLabels"
  >;
  playback: Pick<
    ReturnType<typeof usePlayback>,
    | "cancelScrubPlaybackResume"
    | "startPlayback"
    | "jumpPlayheadTo"
    | "jumpToClipStart"
    | "playableClipCount"
    | "playFromLoopStart"
    | "revealTimelineAt"
    | "skipToEdge"
  >;
  historyCommands: ReturnType<typeof useProjectHistoryCommands>;
  fxEditing: Pick<
    ReturnType<typeof useFxEditing>,
    "addFxDevice" | "editEffects" | "setLayerFxEnabled"
  >;
  // Re-resolves the audio mix, from the Audio row's menu.
  refreshAudio: () => void;
  panels: {
    fxPanel: Pick<
      ReturnType<typeof useFxPanelModel>,
      "fxLaneId" | "selectedFxDevice"
    >;
    previewVolume: ReturnType<typeof usePreviewVolume>;
  };
  mediaItemsById: Map<string, MediaItem>;
  laneStatusById: Map<string, LaneStatus>;
  playbackOriginRef: RefObject<number>;
  spaceHoldRef: { current: ReturnType<typeof createSpaceHold> };
  timelineScrollRef: RefObject<HTMLDivElement | null>;
  arrangementLanesRef: RefObject<HTMLDivElement | null>;
  clipClipboardRef: RefObject<ClipClipboard | null>;
  isPlaying: boolean;
  setIsPlaying: Dispatch<SetStateAction<boolean>>;
  mediaPreview: Pick<MediaPreviewModel, "previewTab" | "toggleMediaPlayback">;
  setStatus: Dispatch<SetStateAction<string>>;
};

// Editing the timeline: inserting clips (useClipInsertion), clip and range
// commands (useClipActions, useSourceClipActions), layer and source track
// commands (useLayerActions, useSourceTrackActions), the context
// and Edit menus (useMenus), keyboard shortcuts and Space playback, and clip
// and source clip drags (useClipDrag, useSourceSpanDrag).
export function useTimelineEditing({
  project,
  store,
  selection,
  viewport,
  layout,
  playback,
  historyCommands,
  fxEditing,
  refreshAudio,
  panels: { fxPanel, previewVolume },
  mediaItemsById,
  laneStatusById,
  playbackOriginRef,
  spaceHoldRef,
  timelineScrollRef,
  arrangementLanesRef,
  clipClipboardRef,
  isPlaying,
  setIsPlaying,
  mediaPreview,
  setStatus,
}: TimelineEditingInputs) {
  const {
    snapEnabled,
    bpm,
    fps,
    lanes,
    sourceTracks,
    sourceSpans,
    clips,
    effects,
    projectDurationFrames,
    sourceTracksLocked = false,
  } = project;
  const {
    commitProjectChange,
    amendProject,
    dispatchProject,
    canUndo,
    canRedo,
    undoLabel,
    redoLabel,
    playheadQRef,
    setPlayheadQ,
    isWorkspaceReadOnlyRef,
    refuseReadOnlyEdit,
  } = store;
  const {
    setDragPreviewClips,
    setSelectedClipId,
    setClipMenu,
    renamingLaneId,
    setRenamingLaneId,
    selectedLaneId,
    setSelectedLaneId,
    pendingSelection,
    setPendingSelection,
    dragState,
    setDragState,
    timelineDragState,
    timelineClips,
    selectedClip,
    selectLaneFromLabel,
    focusLaneLabel,
    sourceSpanDrag,
    setSourceSpanDrag,
    setDragPreviewSourceSpans,
    sourceSelection,
    selectSource,
    selectionItems,
    applySelection,
    isInMultiSelection,
    toggleSelection,
    selectionItemsRef,
  } = selection;
  const { barLength, beatUnit, snapUnit, quarterPx, totalQuarters } = viewport;
  const {
    labelWidth,
    isInspectorCollapsed,
    toggleInspectorCollapsed,
    shortcutLabels,
  } = layout;
  const {
    cancelScrubPlaybackResume,
    startPlayback,
    jumpPlayheadTo,
    jumpToClipStart,
    playableClipCount,
    playFromLoopStart,
    revealTimelineAt,
    skipToEdge,
  } = playback;
  const { handleUndo, handleRedo } = historyCommands;
  const { addFxDevice, setLayerFxEnabled } = fxEditing;

  const timelineContentEndQ = useMemo(
    () =>
      getTimelineContentEndQ(
        timelineClips,
        sourceSpans,
        bpm,
        barLength,
        getSessionLengthQ(projectDurationFrames, fps, bpm),
      ),
    [barLength, bpm, fps, projectDurationFrames, sourceSpans, timelineClips],
  );

  const {
    commitPendingSelectionToSourceTrack,
    insertFillClip,
    insertTextClip,
    insertFxClip,
    createSourceSpanClip,
    addSourceSpanToArrangement,
    handleRandomizeTimeline,
  } = useClipInsertion({
    barLength,
    bpm,
    clips,
    commitProjectChange,
    dispatchProject,
    fps,
    lanes,
    mediaItemsById,
    pendingSelection,
    playbackOriginRef,
    projectDurationFrames,
    revealTimelineAt,
    setDragPreviewClips,
    setIsPlaying,
    setPendingSelection,
    setPlayheadQ,
    setSelectedClipId,
    setStatus,
    sourceSpans,
    sourceTracks,
  });

  useSpacePlayback({
    cancelScrubPlaybackResume,
    clipCount: playableClipCount,
    dragState,
    isPlaying,
    isMediaTabActive: mediaPreview.previewTab === "media",
    toggleMediaPlayback: mediaPreview.toggleMediaPlayback,
    playFromLoopStart,
    setIsPlaying,
    spaceHoldRef,
    startPlayback,
    timelineDragState,
    timelineScrollRef,
  });

  const multi = useMultiSelectionActions({
    bpm,
    clipClipboardRef,
    commitProjectChange,
    effects,
    playheadQRef,
    selectionItems,
    applySelection,
    setPendingSelection,
    setStatus,
    sourceSpans,
    sourceTracksLocked,
    timelineClips,
  });

  const {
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
    clipActionsRef,
  } = useClipActions({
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
  });

  const { sourceClipActions, sourceClipActionsRef } = useSourceClipActions({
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
  });
  const selectedSourceSpan = selectedClip
    ? undefined
    : sourceSpans.find((span) => span.id === sourceSelection?.sourceSpanId);

  const {
    handleCreateLayer,
    insertLayer,
    duplicateLayer,
    deleteLayer,
    moveLayer,
    layerReorder,
    commitLayerRename,
    addLayerFx,
  } = useLayerActions({
    addFxDevice,
    arrangementLanesRef,
    commitProjectChange,
    focusLaneLabel,
    isInspectorCollapsed,
    lanes,
    pendingSelection,
    selectLaneFromLabel,
    selectedClip,
    setPendingSelection,
    setRenamingLaneId,
    setSelectedClipId,
    setStatus,
    timelineScrollRef,
    toggleInspectorCollapsed,
  });

  const {
    sourceTracksListRef,
    renamingSourceTrackId,
    setRenamingSourceTrackId,
    commitSourceTrackRename,
    cancelSourceTrackRename,
    createEmptySourceTrack,
    duplicateSourceTrack,
    deleteSourceTrack,
    moveSourceTrack,
    sourceTrackReorder,
    setSourceTracksLocked,
  } = useSourceTrackActions({
    commitProjectChange,
    selectedClip,
    setSelectedClipId,
    selectSource,
    setStatus,
    sourceSelection,
    sourceTracks,
    sourceTracksLocked,
    timelineScrollRef,
  });
  const selectedSourceTrack = findSelectedSourceTrack(
    sourceSelection,
    sourceTracks,
  );

  const {
    openArrangementClipMenu,
    openLaneMenu,
    openLayerMenu,
    openAudioMenu,
    openSourceSpanMenu,
    openSourceLaneMenu,
    openSourceTrackMenu,
    getClipMenuEntries,
    getEditMenuEntries,
    getHistoryEntries,
  } = useMenus({
    addLayerFx,
    barLength,
    bpm,
    canRedo,
    canUndo,
    clipClipboardRef,
    commitPendingSelectionToSourceTrack,
    copyArrangementClip,
    copySelection,
    copySelectionRange,
    copySourceSpanToLayer,
    cutArrangementClip,
    cutSelection,
    deleteArrangementClip,
    deleteLayer,
    deleteSelection,
    deleteSourceTrack,
    duplicateArrangementClip,
    duplicateLayer,
    duplicateSourceTrack,
    fxLaneId: fxPanel.fxLaneId,
    handleRedo,
    handleUndo,
    insertFillClip,
    isInMultiSelection,
    insertFxClip,
    insertLayer,
    insertTextClip,
    jumpToClipStart,
    laneStatusById,
    lanes,
    moveLayer,
    moveSourceTrack,
    pasteArrangementClip,
    pendingSelection,
    playheadQRef,
    quarterPx,
    redoLabel,
    refreshAudio,
    renamingLaneId,
    renamingSourceTrackId,
    selectLaneFromLabel,
    selectSource,
    selectedClip,
    selectedLaneId,
    selectedSourceSpan,
    selectedSourceTrack,
    setClipMenu,
    setLayerFxEnabled,
    setPendingSelection,
    setRenamingLaneId,
    setRenamingSourceTrackId,
    setSelectedClipId,
    setSelectedLaneId,
    shortcutLabels,
    snapEnabled,
    snapUnit,
    sourceClipActions,
    sourceSpans,
    sourceTracks,
    sourceTracksLocked,
    splitArrangementClip,
    timelineClips,
    timelineScrollRef,
    undoLabel,
  });

  useKeyboardShortcuts({
    bpm,
    clipActionsRef,
    clipClipboardRef,
    commitPendingSelectionToSourceTrack,
    deleteSourceTrack,
    dragState,
    duplicateSourceTrack,
    fps,
    fxLaneId: fxPanel.fxLaneId,
    handleRedo,
    handleUndo,
    lanes,
    lockPlaybackSelection: viewport.lockPlaybackSelection,
    pendingSelection,
    playbackOriginRef,
    playbackSelection: viewport.playbackSelection,
    playheadQRef,
    selectedClip,
    selectedSourceSpan,
    selectedSourceTrack,
    setLoopRegion: viewport.setLoopRegion,
    setPendingSelection,
    setPlayheadQ,
    setSelectedClipId,
    setSelectedLaneId,
    skipToEdge,
    sourceClipActionsRef,
    timelineContentEndQ,
    timelineDragState,
    timelineScrollRef,
    totalQuarters,
  });

  useMidiDeviceControls({
    effects: project.effects,
    selectedEffectId: fxPanel.selectedFxDevice?.id,
    sourceTrackIds: useMemo(
      () => sourceTracks.map((track) => track.id),
      [sourceTracks],
    ),
    editEffects: fxEditing.editEffects,
    previewVolume: previewVolume.previewVolume.volume,
    setPreviewVolume: previewVolume.setPreviewVolume,
  });

  const { keyMap, midiMap } = useMidiMap({
    keyMap: useKeyMap({
      effects: project.effects,
      keyMappings: project.keyMappings,
      commitProjectChange,
      editEffects: fxEditing.editEffects,
      setStatus,
    }),
    effects: project.effects,
    midiMappings: project.midiMappings,
    commitProjectChange,
    amendProject,
    editEffects: fxEditing.editEffects,
    setStatus,
  });

  const marquee = useMarqueeSelection({
    timelineScrollRef,
    sourceSpans,
    selectionItemsRef,
    applySelection,
  });

  useClipDrag({
    dragState,
    setDragState,
    setDragPreviewClips,
    setDragPreviewSourceSpans,
    setPendingSelection,
    setSelectedClipId,
    toggleSelection,
    applySelection,
    setSelectedLaneId,
    marquee,
    clips,
    sourceSpans,
    bpm,
    beatUnit,
    snapUnit,
    snapEnabled,
    sourceTracksLocked,
    quarterPx,
    totalQuarters,
    labelWidth,
    timelineScrollRef,
    playbackOriginRef,
    isWorkspaceReadOnlyRef,
    refuseReadOnlyEdit,
    setIsPlaying,
    setPlayheadQ,
    jumpToClipStart,
    commitProjectChange,
  });

  useSelectionOutsidePress(
    pendingSelection !== null,
    setPendingSelection,
    timelineScrollRef,
  );
  useTimelineFocusRelease();

  useSourceSpanDrag({
    sourceSpanDrag,
    setSourceSpanDrag,
    setDragPreviewSourceSpans,
    setDragPreviewClips,
    sourceSpans,
    clips,
    selectionItems,
    bpm,
    beatUnit,
    totalQuarters,
    fps,
    snapUnit,
    snapEnabled,
    sourceTracksLocked,
    quarterPx,
    isWorkspaceReadOnlyRef,
    refuseReadOnlyEdit,
    commitProjectChange,
  });

  // What the memoized timeline rows take, kept stable so they don't
  // re-render with the app.
  const rowHandlers = useStableHandlers({
    addSourceSpanToArrangement,
    openArrangementClipMenu,
    openLaneMenu,
    openSourceSpanMenu,
    openSourceLaneMenu,
    openSourceTrackMenu,
    commitSourceTrackRename,
    cancelSourceTrackRename,
  });

  return {
    ...rowHandlers,
    keyMap,
    midiMap,
    marqueeRect: marquee.marqueeRect,
    handleRandomizeTimeline,
    handleCreateLayer,
    layerReorder,
    commitLayerRename,
    openLayerMenu,
    openAudioMenu,
    sourceTracksListRef,
    sourceTrackReorder,
    sourceTracksLocked,
    setSourceTracksLocked,
    renamingSourceTrackId,
    setRenamingSourceTrackId,
    createEmptySourceTrack,
    getClipMenuEntries,
    getEditMenuEntries,
    getHistoryEntries,
    timelineContentEndQ,
  };
}
