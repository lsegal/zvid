import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { INITIAL_PROJECT_STATE } from "../app/constants.ts";
import { formatHistoryStatus } from "../app/format.ts";
import { patchProjectState } from "../app/session-project.ts";
import type {
  ArrangementClip,
  DragState,
  ProjectState,
  TimelineDragState,
  TimelineSelection,
} from "../app/types.ts";
import type {
  SavedWorkspaceSession,
  WorkspaceAccess,
} from "../app/workspace-types.ts";
import { createPlayheadSignal } from "../playhead-signal";
import {
  createProjectHistoryState,
  isProjectEditAction,
  type ProjectHistoryAction,
  type ProjectHistoryState,
  projectHistoryReducer,
} from "../project-history";
import { toProjectHistoryState } from "../workspace-session.ts";

export type ProjectStoreInputs = {
  access: WorkspaceAccess;
  restoredSession: SavedWorkspaceSession | null;
};

// The project's undo history, the edits that go through it, the read-only
// guard that refuses them in a tab that doesn't save, and the playhead.
export function useProjectStore({
  access,
  restoredSession,
}: ProjectStoreInputs) {
  const [projectHistory, dispatchProjectHistory] = useReducer(
    projectHistoryReducer<ProjectState>,
    restoredSession,
    (session) =>
      session
        ? toProjectHistoryState(session.history)
        : createProjectHistoryState(INITIAL_PROJECT_STATE),
  );
  const canUndo = projectHistory.past.length > 0;
  const canRedo = projectHistory.future.length > 0;
  const undoLabel = projectHistory.past[projectHistory.past.length - 1]?.label;
  const redoLabel = projectHistory.future[0]?.label;

  const [initialPlayheadQ] = useState(
    () => restoredSession?.view.playheadQ ?? 0,
  );
  const [playheadQ, setPlayheadQState] = useState(initialPlayheadQ);

  const [workspaceAccess, setWorkspaceAccess] = useState(access);
  // Edits in a tab that doesn't save the session would be lost, so a
  // read-only tab refuses them and asks to take the session over instead.
  const isWorkspaceReadOnly =
    workspaceAccess === "read-only" || workspaceAccess === "taken-over";
  const isWorkspaceReadOnlyRef = useRef(isWorkspaceReadOnly);
  isWorkspaceReadOnlyRef.current = isWorkspaceReadOnly;
  const [isTakeOverPromptOpen, setIsTakeOverPromptOpen] = useState(false);
  // Whether the project has edits that were never saved. Every edit sets
  // it; saving, opening or starting a session clears it. A refresh keeps it,
  // and a session saved before it was kept counts as unsaved.
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(
    () => restoredSession?.view.hasUnsavedChanges ?? Boolean(restoredSession),
  );
  // Returns true, and opens the Take over prompt, when this tab is read-only.
  const refuseReadOnlyEdit = useCallback(() => {
    if (!isWorkspaceReadOnlyRef.current) {
      return false;
    }

    setIsTakeOverPromptOpen(true);
    return true;
  }, []);
  // Returns false when a read-only tab refused the edit, so callers report
  // success, and move the playhead or selection, only for an applied edit.
  const dispatchProject = useCallback(
    (action: ProjectHistoryAction<ProjectState>): boolean => {
      if (isProjectEditAction(action)) {
        if (refuseReadOnlyEdit()) {
          return false;
        }
        setHasUnsavedChanges(true);
      }

      dispatchProjectHistory(action);
      return true;
    },
    [refuseReadOnlyEdit],
  );

  const playheadQRef = useRef(initialPlayheadQ);
  const [playheadSignal] = useState(() =>
    createPlayheadSignal(initialPlayheadQ),
  );
  // Seeks move the live playhead and state together. Playback advances only
  // the live playhead each frame and commits it to state now and then.
  const setPlayheadQ = useCallback(
    (nextQ: number) => {
      playheadQRef.current = nextQ;
      playheadSignal.set(nextQ);
      setPlayheadQState(nextQ);
    },
    [playheadSignal],
  );
  const projectSnapshotRef = useRef(projectHistory.present);

  const commitProjectChange = useCallback(
    (label: string, updater: (current: ProjectState) => ProjectState) =>
      dispatchProject({ type: "commit", label, updater }),
    [dispatchProject],
  );

  // Zoom changes the project without editing it, so a read-only tab still
  // applies it.
  const commitViewChange = useCallback(
    (label: string, updater: (current: ProjectState) => ProjectState) => {
      dispatchProjectHistory({ type: "commit", label, updater });
    },
    [],
  );

  // Media analysis that finished in the background fills in what the project's
  // media is, in every state of the history: no undo step, no lost redo, no
  // undo back to unanalyzed media, and nothing unsaved. A read-only tab still
  // applies it, since it reads the same files.
  const hydrateProject = useCallback(
    (updater: (current: ProjectState) => ProjectState) => {
      dispatchProjectHistory({ type: "amend", updater });
    },
    [],
  );

  // A correction that isn't an edit of its own, which the session still has to
  // save. A read-only tab leaves it to the tab that owns the session, without
  // asking to take over for what the user didn't do.
  const amendProject = useCallback(
    (updater: (current: ProjectState) => ProjectState) => {
      if (isWorkspaceReadOnlyRef.current) {
        return;
      }
      setHasUnsavedChanges(true);
      dispatchProjectHistory({ type: "amend", updater });
    },
    [],
  );

  const commitProjectPatch = useCallback(
    (label: string, patch: Partial<ProjectState>) =>
      commitProjectChange(label, (current) =>
        patchProjectState(current, patch),
      ),
    [commitProjectChange],
  );

  return {
    projectHistory,
    dispatchProjectHistory,
    dispatchProject,
    canUndo,
    canRedo,
    undoLabel,
    redoLabel,
    initialPlayheadQ,
    playheadQ,
    setPlayheadQState,
    playheadQRef,
    playheadSignal,
    setPlayheadQ,
    workspaceAccess,
    setWorkspaceAccess,
    isWorkspaceReadOnly,
    isWorkspaceReadOnlyRef,
    isTakeOverPromptOpen,
    setIsTakeOverPromptOpen,
    hasUnsavedChanges,
    setHasUnsavedChanges,
    refuseReadOnlyEdit,
    projectSnapshotRef,
    commitProjectChange,
    commitViewChange,
    hydrateProject,
    amendProject,
    commitProjectPatch,
  };
}

export type ProjectStore = ReturnType<typeof useProjectStore>;

export type ProjectHistoryCommandsInputs = {
  projectHistory: ProjectHistoryState<ProjectState>;
  dispatchProjectHistory: Dispatch<ProjectHistoryAction<ProjectState>>;
  projectSnapshotRef: { current: ProjectState };
  undoLabel: string | undefined;
  redoLabel: string | undefined;
  // Undo and redo wait while a recording pass is open, so neither can remove
  // a track being recorded and lose its take.
  isRecordingPassOpen?: boolean;
  refuseReadOnlyEdit: () => boolean;
  setHasUnsavedChanges: Dispatch<SetStateAction<boolean>>;
  finishTextEdit: () => void;
  stopTimelineAudibleScrub: () => void;
  setIsPlaying: Dispatch<SetStateAction<boolean>>;
  setDragPreviewClips: Dispatch<SetStateAction<ArrangementClip[] | null>>;
  setDragState: Dispatch<SetStateAction<DragState | null>>;
  setPendingSelection: Dispatch<SetStateAction<TimelineSelection | null>>;
  setTimelineDragState: Dispatch<SetStateAction<TimelineDragState | null>>;
  setStatus: Dispatch<SetStateAction<string>>;
};

// Undo and redo, which first end whatever gesture or text edit is open.
// App calls this where it declared them, so the snapshot ref still syncs in
// the same effect order.
export function useProjectHistoryCommands({
  projectHistory,
  dispatchProjectHistory,
  projectSnapshotRef,
  undoLabel,
  redoLabel,
  isRecordingPassOpen = false,
  refuseReadOnlyEdit,
  setHasUnsavedChanges,
  finishTextEdit,
  stopTimelineAudibleScrub,
  setIsPlaying,
  setDragPreviewClips,
  setDragState,
  setPendingSelection,
  setTimelineDragState,
  setStatus,
}: ProjectHistoryCommandsInputs) {
  // A knob or fader drag (or any `transient` gesture) is still open, so undo
  // and redo wait until its commit records it as one step.
  const isGestureOpen = projectHistory.transientBase !== undefined;

  const handleUndo = useCallback(() => {
    if (!undoLabel) {
      return;
    }
    if (isRecordingPassOpen) {
      setStatus("Stop recording before you undo.");
      return;
    }
    if (isGestureOpen) {
      setStatus("Finish the change before you undo.");
      return;
    }
    if (refuseReadOnlyEdit()) {
      return;
    }

    // An open text edit is committed first, so undo steps over it whole.
    finishTextEdit();
    stopTimelineAudibleScrub();
    setIsPlaying(false);
    setDragPreviewClips(null);
    setDragState(null);
    setPendingSelection(null);
    setTimelineDragState(null);
    dispatchProjectHistory({ type: "undo" });
    setHasUnsavedChanges(true);
    setStatus(formatHistoryStatus("Undid", undoLabel));
  }, [
    dispatchProjectHistory,
    finishTextEdit,
    isGestureOpen,
    isRecordingPassOpen,
    refuseReadOnlyEdit,
    setDragPreviewClips,
    setDragState,
    setHasUnsavedChanges,
    setIsPlaying,
    setPendingSelection,
    setStatus,
    setTimelineDragState,
    stopTimelineAudibleScrub,
    undoLabel,
  ]);

  const handleRedo = useCallback(() => {
    if (!redoLabel) {
      return;
    }
    if (isRecordingPassOpen) {
      setStatus("Stop recording before you redo.");
      return;
    }
    if (isGestureOpen) {
      setStatus("Finish the change before you redo.");
      return;
    }
    if (refuseReadOnlyEdit()) {
      return;
    }

    // An open text edit is committed first, before redoing.
    finishTextEdit();
    stopTimelineAudibleScrub();
    setIsPlaying(false);
    setDragPreviewClips(null);
    setDragState(null);
    setPendingSelection(null);
    setTimelineDragState(null);
    dispatchProjectHistory({ type: "redo" });
    setHasUnsavedChanges(true);
    setStatus(formatHistoryStatus("Redid", redoLabel));
  }, [
    dispatchProjectHistory,
    finishTextEdit,
    isGestureOpen,
    isRecordingPassOpen,
    redoLabel,
    refuseReadOnlyEdit,
    setDragPreviewClips,
    setDragState,
    setHasUnsavedChanges,
    setIsPlaying,
    setPendingSelection,
    setStatus,
    setTimelineDragState,
    stopTimelineAudibleScrub,
  ]);

  useEffect(() => {
    projectSnapshotRef.current = projectHistory.present;
  }, [projectHistory.present, projectSnapshotRef]);

  return { handleUndo, handleRedo };
}
