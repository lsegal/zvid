import type { Dispatch, SetStateAction } from "react";
import type {
  ArrangementClip,
  LocalMediaOverride,
  ProjectState,
  SessionMediaCheck,
  TimelineSelection,
} from "../app/types.ts";
import type { ImportNoticeContent } from "../components/ImportNotice";
import type { MediaItem } from "../media";
import type { ProjectHistoryState } from "../project-history";
import type { WorkspaceSessionSource } from "../workspace-session.ts";

export type SessionIOInputs = {
  projectHistory: ProjectHistoryState<ProjectState>;
  commitProjectChange: (
    label: string,
    updater: (current: ProjectState) => ProjectState,
  ) => void;
  hydrateProject: (updater: (current: ProjectState) => ProjectState) => void;
  sessionName: string | null;
  mediaItems: MediaItem[];
  projectMediaItems: MediaItem[];
  playheadQRef: { current: number };
  setPlayheadQ: (nextQ: number) => void;
  selectedClipId: string | undefined;
  setSelectedClipId: Dispatch<SetStateAction<string | undefined>>;
  setSelectedLaneId: Dispatch<SetStateAction<string | undefined>>;
  sessionSource: WorkspaceSessionSource;
  setSessionSource: Dispatch<SetStateAction<WorkspaceSessionSource>>;
  setImportNotice: Dispatch<SetStateAction<ImportNoticeContent | null>>;
  setDragPreviewClips: Dispatch<SetStateAction<ArrangementClip[] | null>>;
  setPendingSelection: Dispatch<SetStateAction<TimelineSelection | null>>;
  setArrangementEmptyStateDismissed: Dispatch<SetStateAction<boolean>>;
  resetRowHeights: () => void;
  seedLocalMediaItems: (items: MediaItem[]) => void;
  cacheLocalMediaItems: (items: MediaItem[]) => Promise<void>;
  localMediaOverridesRef: { current: Record<string, LocalMediaOverride> };
  sessionMediaCheckRef: { current: SessionMediaCheck | null };
  claimWorkspaceSession: () => void;
  reportSessionMediaCheck: () => void;
  refuseReadOnlyEdit: () => boolean;
  setHasUnsavedChanges: Dispatch<SetStateAction<boolean>>;
  setStatus: Dispatch<SetStateAction<string>>;
};
