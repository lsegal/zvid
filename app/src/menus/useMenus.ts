import type { ClipMenuState } from "../app/types.ts";
import type { ContextMenuEntry } from "../context-menu.ts";
import { buildAudioMenuEntries } from "./audio-menu.ts";
import { buildEditMenuEntries } from "./edit-menu.ts";
import { buildHistoryEntries } from "./entries/edit-history.ts";
import { createMenuOpeners } from "./menu-openers.ts";
import type { MenusInputs } from "./menus-inputs.ts";
import { createSourceMenuEntries } from "./source-menu-entries.ts";
import { buildSourceTrackMenuEntries } from "./source-track-menu.ts";
import { createTimelineMenuEntries } from "./timeline-menu-entries.ts";
import { useKeyboardContextMenu } from "./useKeyboardContextMenu.ts";

export type { MenusInputs } from "./menus-inputs.ts";

// Opens the right-click menus and builds their entries, and the Edit menu's,
// from the current selection.
export function useMenus(inputs: MenusInputs) {
  const {
    canRedo,
    canUndo,
    deleteSourceTrack,
    duplicateSourceTrack,
    fxLaneId,
    handleRedo,
    handleUndo,
    lanes,
    moveSourceTrack,
    pendingSelection,
    playheadQRef,
    quarterPx,
    redoLabel,
    refreshAudio,
    selectedClip,
    selectedLaneId,
    selectedSourceSpan,
    selectedSourceTrack,
    setClipMenu,
    setRenamingSourceTrackId,
    setSelectedLaneId,
    shortcutLabels,
    sourceSpans,
    sourceTracks,
    sourceTracksLocked,
    timelineClips,
    timelineScrollRef,
    undoLabel,
  } = inputs;
  const openers = createMenuOpeners(inputs);
  const { getSourceSpanMenuEntries, getSourceLaneMenuEntries } =
    createSourceMenuEntries(inputs);
  const {
    getSelectionMenuEntries,
    getLayerMenuEntries,
    getArrangementClipEntries,
  } = createTimelineMenuEntries(inputs);

  useKeyboardContextMenu({
    fxLaneId,
    pendingSelection,
    playheadQRef,
    quarterPx,
    selectedClip,
    selectedSourceSpan,
    selectedSourceTrack,
    setClipMenu,
    setSelectedLaneId,
    timelineScrollRef,
  });

  function getClipMenuEntries(menu: ClipMenuState): ContextMenuEntry[] {
    if (menu.kind === "audio") {
      return getAudioMenuEntries();
    }

    if (menu.kind === "layer") {
      const lane = lanes.find((item) => item.id === menu.laneId);
      return lane ? getLayerMenuEntries(lane) : [];
    }

    if (menu.kind === "source-track") {
      const track = sourceTracks.find((item) => item.id === menu.trackId);
      return track
        ? buildSourceTrackMenuEntries({
            tracks: sourceTracks,
            trackId: track.id,
            locked: sourceTracksLocked,
            actions: {
              rename: () => setRenamingSourceTrackId(track.id),
              duplicate: () => duplicateSourceTrack(track),
              remove: () => deleteSourceTrack(track),
              moveUp: () => moveSourceTrack(track, -1),
              moveDown: () => moveSourceTrack(track, 1),
            },
          })
        : [];
    }

    if (menu.kind === "selection") {
      return pendingSelection ? getSelectionMenuEntries(pendingSelection) : [];
    }

    if (menu.kind === "span") {
      const span = sourceSpans.find((item) => item.id === menu.spanId);
      return span ? getSourceSpanMenuEntries(span) : [];
    }

    if (menu.kind === "source-lane") {
      return sourceTracks.some((track) => track.id === menu.trackId)
        ? getSourceLaneMenuEntries(menu.trackId, menu.pointerQ)
        : [];
    }

    const clip =
      menu.kind === "clip"
        ? timelineClips.find((item) => item.id === menu.clipId)
        : undefined;
    return getArrangementClipEntries(
      clip,
      menu.kind === "lane" ? menu.laneId : clip?.laneId,
    );
  }

  function getAudioMenuEntries() {
    return buildAudioMenuEntries({ refresh: refreshAudio });
  }

  // Undo and Redo, which the phone also shows as buttons.
  function getHistoryEntries(): ContextMenuEntry[] {
    return buildHistoryEntries({
      undoLabel,
      redoLabel,
      canUndo,
      canRedo,
      shortcuts: shortcutLabels,
      undo: handleUndo,
      redo: handleRedo,
    });
  }

  // Built when the Edit menu opens, so it reflects the current selection.
  function getEditMenuEntries(): ContextMenuEntry[] {
    const selectedLane = lanes.find((lane) => lane.id === selectedLaneId);
    return buildEditMenuEntries(getHistoryEntries(), {
      clip: selectedClip?.label,
      // A selected source clip gives Cut, Copy and Paste only: Edit has no
      // Clip submenu for it, so its Split never splits a source clip. With
      // a source track selected, Paste goes into it.
      clipEntries:
        selectedSourceSpan && !selectedClip
          ? getSourceSpanMenuEntries(selectedSourceSpan)
          : getArrangementClipEntries(
              selectedClip,
              undefined,
              selectedClip ? undefined : selectedSourceTrack?.id,
            ),
      selectionEntries: pendingSelection
        ? getSelectionMenuEntries(pendingSelection)
        : undefined,
      layer: selectedLane
        ? {
            name: selectedLane.name,
            entries: getLayerMenuEntries(selectedLane),
          }
        : undefined,
      audioEntries: getAudioMenuEntries(),
    });
  }

  return {
    ...openers,
    getClipMenuEntries,
    getEditMenuEntries,
    getHistoryEntries,
  };
}
