import { useCallback } from "react";
import { createNewSessionHistory } from "../app/new-session.ts";
import { findRestoredSelection } from "../app/workspace-boot.ts";
import type { SavedWorkspaceSession } from "../app/workspace-types.ts";
import { isArrangementEmptyStateDismissedOnOpen } from "../arrangement-empty-state.ts";
import { toProjectHistoryState } from "../workspace-session.ts";
import type { WorkspacePersistenceInputs } from "./useWorkspacePersistence.ts";

export type ApplyWorkspaceSessionInputs = Pick<
  WorkspacePersistenceInputs,
  | "dispatchProjectHistory"
  | "playbackOriginRef"
  | "sessionMediaCheckRef"
  | "setArrangementEmptyStateDismissed"
  | "setDragPreviewClips"
  | "setDragState"
  | "setHasUnsavedChanges"
  | "setImportNotice"
  | "setIsPlaying"
  | "setPendingSelection"
  | "setPlayheadQ"
  | "setSelectedClipId"
  | "setSelectedLaneId"
  | "setSessionSource"
  | "setSourceSelection"
  | "setTimelineDragState"
  | "stopTimelineAudibleScrub"
  | "timelineScrollRef"
>;

// Puts a saved session, or a blank one for null, in place of the current
// one: stops playback and gestures and restores its history, selection,
// playhead and scroll position.
export function useApplyWorkspaceSession({
  dispatchProjectHistory,
  playbackOriginRef,
  sessionMediaCheckRef,
  setArrangementEmptyStateDismissed,
  setDragPreviewClips,
  setDragState,
  setHasUnsavedChanges,
  setImportNotice,
  setIsPlaying,
  setPendingSelection,
  setPlayheadQ,
  setSelectedClipId,
  setSelectedLaneId,
  setSessionSource,
  setSourceSelection,
  setTimelineDragState,
  stopTimelineAudibleScrub,
  timelineScrollRef,
}: ApplyWorkspaceSessionInputs) {
  return useCallback(
    (session: SavedWorkspaceSession | null) => {
      stopTimelineAudibleScrub();
      setIsPlaying(false);
      setDragPreviewClips(null);
      setDragState(null);
      setPendingSelection(null);
      setTimelineDragState(null);
      sessionMediaCheckRef.current = null;
      dispatchProjectHistory({
        type: "restore",
        history: session
          ? toProjectHistoryState(session.history)
          : createNewSessionHistory(),
      });
      setHasUnsavedChanges(
        session ? (session.view.hasUnsavedChanges ?? true) : false,
      );
      const selection = findRestoredSelection(session);
      setSelectedClipId(selection.selectedClipId);
      setSelectedLaneId(selection.selectedLaneId);
      setSourceSelection(selection.sourceSelection);
      setPlayheadQ(session?.view.playheadQ ?? 0);
      playbackOriginRef.current = session?.view.playheadQ ?? 0;
      setSessionSource(session?.source ?? { kind: "none" });
      setImportNotice(session?.importNotice ?? null);
      setArrangementEmptyStateDismissed(
        session
          ? isArrangementEmptyStateDismissedOnOpen(
              session.history.present.clips.length,
            )
          : false,
      );
      const scroller = timelineScrollRef.current;
      if (scroller) {
        scroller.scrollLeft = session?.view.scrollLeft ?? 0;
        scroller.scrollTop = session?.view.scrollTop ?? 0;
      }
    },
    [
      dispatchProjectHistory,
      playbackOriginRef,
      sessionMediaCheckRef,
      setArrangementEmptyStateDismissed,
      setDragPreviewClips,
      setDragState,
      setHasUnsavedChanges,
      setImportNotice,
      setIsPlaying,
      setPendingSelection,
      setPlayheadQ,
      setSelectedClipId,
      setSelectedLaneId,
      setSessionSource,
      setSourceSelection,
      setTimelineDragState,
      stopTimelineAudibleScrub,
      timelineScrollRef,
    ],
  );
}
