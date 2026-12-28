import type { Dispatch, SetStateAction } from "react";
import {
  isPristineProjectHistory,
  OPEN_WHILE_COLLABORATING_REASON,
} from "../app/new-session.ts";
import type { CollaborationMode } from "../app/types.ts";
import type { WorkspaceBoot } from "../app/workspace-types.ts";
import type { AppMedia } from "./useAppMedia.ts";
import type { ProjectStore } from "./useProjectStore.ts";
import { useSampleProject } from "./useSampleProject.ts";
import { useSessionIO } from "./useSessionIO.ts";
import type { TimelineSelectionState } from "./useTimelineSelection.ts";
import type { WorkspaceSession } from "./useWorkspaceSession.ts";

export type SessionFilesInputs = {
  boot: WorkspaceBoot;
  collaborationMode: CollaborationMode;
  store: Pick<
    ProjectStore,
    | "projectHistory"
    | "commitProjectChange"
    | "hydrateProject"
    | "playheadQRef"
    | "setPlayheadQ"
    | "refuseReadOnlyEdit"
    | "setHasUnsavedChanges"
  >;
  selection: Pick<
    TimelineSelectionState,
    | "selectedClipId"
    | "setSelectedClipId"
    | "setSelectedLaneId"
    | "setDragPreviewClips"
    | "setPendingSelection"
  >;
  media: Pick<
    AppMedia,
    | "mediaItems"
    | "seedLocalMediaItems"
    | "cacheLocalMediaItems"
    | "localMediaOverridesRef"
  >;
  workspace: Pick<
    WorkspaceSession,
    | "sessionSource"
    | "setSessionSource"
    | "setImportNotice"
    | "sessionMediaCheckRef"
    | "claimWorkspaceSession"
    | "reportSessionMediaCheck"
  >;
  setArrangementEmptyStateDismissed: Dispatch<SetStateAction<boolean>>;
  setLayersCollapsed: (collapsed: boolean) => void;
  resetRowHeights: () => void;
  setStatus: Dispatch<SetStateAction<string>>;
};

// Opening, importing and saving sessions and media (useSessionIO), and the
// bundled sample (useSampleProject).
export function useSessionFiles({
  boot,
  collaborationMode,
  store,
  selection,
  media,
  workspace,
  setArrangementEmptyStateDismissed,
  setLayersCollapsed,
  resetRowHeights,
  setStatus,
}: SessionFilesInputs) {
  const { projectHistory, refuseReadOnlyEdit } = store;
  const sessionIO = useSessionIO({
    projectHistory,
    commitProjectChange: store.commitProjectChange,
    hydrateProject: store.hydrateProject,
    sessionName: projectHistory.present.sessionName,
    mediaItems: media.mediaItems,
    projectMediaItems: projectHistory.present.mediaItems,
    playheadQRef: store.playheadQRef,
    setPlayheadQ: store.setPlayheadQ,
    selectedClipId: selection.selectedClipId,
    setSelectedClipId: selection.setSelectedClipId,
    setSelectedLaneId: selection.setSelectedLaneId,
    sessionSource: workspace.sessionSource,
    setSessionSource: workspace.setSessionSource,
    setImportNotice: workspace.setImportNotice,
    setDragPreviewClips: selection.setDragPreviewClips,
    setPendingSelection: selection.setPendingSelection,
    setArrangementEmptyStateDismissed,
    resetRowHeights,
    seedLocalMediaItems: media.seedLocalMediaItems,
    cacheLocalMediaItems: media.cacheLocalMediaItems,
    localMediaOverridesRef: media.localMediaOverridesRef,
    sessionMediaCheckRef: workspace.sessionMediaCheckRef,
    claimWorkspaceSession: workspace.claimWorkspaceSession,
    reportSessionMediaCheck: workspace.reportSessionMediaCheck,
    refuseReadOnlyEdit,
    setHasUnsavedChanges: store.setHasUnsavedChanges,
    setStatus,
  });
  // File › Open › Session… and Samples replace the whole project, which
  // while sharing or joined would replace every peer's (#2338).
  function refuseOpen() {
    if (collaborationMode !== "idle") {
      setStatus(OPEN_WHILE_COLLABORATING_REASON);
      return true;
    }
    return refuseReadOnlyEdit();
  }
  const sample = useSampleProject({
    boot,
    isPristine: () => isPristineProjectHistory(projectHistory),
    refuseReadOnlyEdit: refuseOpen,
    openSamplePayload: sessionIO.openSamplePayload,
    setLayersCollapsed,
    setStatus,
  });

  return {
    ...sessionIO,
    handleOpenSession: async () => {
      if (collaborationMode !== "idle") {
        setStatus(OPEN_WHILE_COLLABORATING_REASON);
        return;
      }
      await sessionIO.handleOpenSession();
    },
    sample,
  };
}
