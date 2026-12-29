import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  buildCollaborationViewModel,
  forgetJoinedRoom,
  getInitialCollaborationConfig,
  ICE_SERVERS,
  IDLE_COLLABORATION_STATE,
  parseCollaborationInvite,
  rememberJoinedRoom,
} from "../app/collaboration-config.ts";
import { COLLAB_STORAGE_KEY } from "../app/constants.ts";
import type {
  ArrangementClip,
  CollaborationMode,
  DragState,
  ProjectState,
  TimelineDragState,
  TimelineSelection,
} from "../app/types.ts";
import { logClient } from "../app/util.ts";
import type {
  CollaborationConnectionState,
  CollaborationController,
} from "../collaboration";
import { buildPersistedCollaborationSettings } from "../collaboration-storage.ts";
import type { ProjectHistoryAction } from "../project-history";
import {
  buildPublicShareUrl,
  generateShareSecret,
  removeInviteParams,
  withJoinedRoom,
} from "../share-invite.ts";
import { shareCopyFailedStatus } from "../share-link";
import { useCollaborationController } from "./useCollaboration-controller.ts";
import { useCollaborationCursor } from "./useCollaboration-cursor.ts";

// The collaboration room, mode and connection state, the share and connect
// dialogs, and the view model that shows them. App calls this first, since
// much of App reads the collaboration mode and state.
export function useCollaborationState() {
  const [initialCollaborationConfig] = useState(() =>
    getInitialCollaborationConfig(),
  );
  const [collaborationRoom, setCollaborationRoom] = useState(
    initialCollaborationConfig.room,
  );
  const [collaborationPassword, setCollaborationPassword] = useState(
    initialCollaborationConfig.password,
  );
  const [collaborationSignaling] = useState(
    initialCollaborationConfig.signaling,
  );
  const [collaborationName] = useState(initialCollaborationConfig.name);
  const [collaborationMode, setCollaborationMode] = useState<CollaborationMode>(
    initialCollaborationConfig.autoConnect ? "connected" : "idle",
  );
  const [isShareDialogOpen, setIsShareDialogOpen] = useState(false);
  const [isStartingShare, setIsStartingShare] = useState(false);
  const [isConnectDialogOpen, setIsConnectDialogOpen] = useState(false);
  const [connectInviteValue, setConnectInviteValue] = useState("");
  const [isStartingConnect, setIsStartingConnect] = useState(false);
  const [hasCopiedShareInvite, setHasCopiedShareInvite] = useState(false);
  const [shareUrl, setShareUrl] = useState("");
  const [collaborationState, setCollaborationState] =
    useState<CollaborationConnectionState>(IDLE_COLLABORATION_STATE);
  const [collaborationIceServers, setCollaborationIceServers] =
    useState<RTCIceServer[]>(ICE_SERVERS);
  const [isDiagnosticsDialogOpen, setIsDiagnosticsDialogOpen] = useState(false);
  const [hostStoppedSharing, setHostStoppedSharing] = useState(false);
  const collaborationColor = initialCollaborationConfig.color;

  const collaborationControllerRef =
    useRef<CollaborationController<ProjectState> | null>(null);
  const shareCopyResetTimeoutRef = useRef<number | null>(null);
  const lastCollaborationCursorRef = useRef("");

  const activeShareRoom = collaborationRoom.trim();
  const isSharing = collaborationMode === "sharing";
  const isConnectedClient = collaborationMode === "connected";
  const collaborationView = useMemo(
    () =>
      buildCollaborationViewModel(
        collaborationMode,
        collaborationState,
        isStartingShare,
        isStartingConnect,
        activeShareRoom,
        collaborationSignaling,
        collaborationIceServers,
        hostStoppedSharing,
      ),
    [
      activeShareRoom,
      collaborationIceServers,
      collaborationMode,
      collaborationSignaling,
      collaborationState,
      hostStoppedSharing,
      isStartingConnect,
      isStartingShare,
    ],
  );

  return {
    initialCollaborationConfig,
    collaborationRoom,
    setCollaborationRoom,
    collaborationPassword,
    setCollaborationPassword,
    collaborationSignaling,
    collaborationName,
    collaborationMode,
    setCollaborationMode,
    isShareDialogOpen,
    setIsShareDialogOpen,
    isStartingShare,
    setIsStartingShare,
    isConnectDialogOpen,
    setIsConnectDialogOpen,
    connectInviteValue,
    setConnectInviteValue,
    isStartingConnect,
    setIsStartingConnect,
    hasCopiedShareInvite,
    setHasCopiedShareInvite,
    shareUrl,
    setShareUrl,
    collaborationState,
    setCollaborationState,
    collaborationIceServers,
    setCollaborationIceServers,
    isDiagnosticsDialogOpen,
    setIsDiagnosticsDialogOpen,
    setHostStoppedSharing,
    collaborationColor,
    collaborationControllerRef,
    shareCopyResetTimeoutRef,
    lastCollaborationCursorRef,
    activeShareRoom,
    isSharing,
    isConnectedClient,
    collaborationView,
  };
}

export type CollaborationStateResult = ReturnType<typeof useCollaborationState>;

export type CollaborationInputs = {
  collaboration: CollaborationStateResult;
  projectState: ProjectState;
  projectSnapshotRef: { current: ProjectState };
  dispatchProjectHistory: Dispatch<ProjectHistoryAction<ProjectState>>;
  setIsPlaying: Dispatch<SetStateAction<boolean>>;
  stopTimelineAudibleScrub: () => void;
  setDragPreviewClips: Dispatch<SetStateAction<ArrangementClip[] | null>>;
  setDragState: Dispatch<SetStateAction<DragState | null>>;
  setPendingSelection: Dispatch<SetStateAction<TimelineSelection | null>>;
  setTimelineDragState: Dispatch<SetStateAction<TimelineDragState | null>>;
  appShellRef: { current: HTMLDivElement | null };
  resolvePeerMedia: (mediaId: string) => Promise<Blob | null>;
  abortPeerMediaTransfers: () => void;
  flushWorkspaceSession: () => Promise<void>;
  viewingSharedSessionRef: { current: boolean };
  restoreOwnWorkspaceSession: () => Promise<boolean>;
  setStatus: Dispatch<SetStateAction<string>>;
};

// Runs the collaboration controller: connects it for the current room,
// applies remote project state, sends this tab's cursor and project, and
// starts, joins, stops or leaves a share.
export function useCollaboration({
  collaboration,
  projectState,
  projectSnapshotRef,
  dispatchProjectHistory,
  setIsPlaying,
  stopTimelineAudibleScrub,
  setDragPreviewClips,
  setDragState,
  setPendingSelection,
  setTimelineDragState,
  appShellRef,
  resolvePeerMedia,
  abortPeerMediaTransfers,
  flushWorkspaceSession,
  viewingSharedSessionRef,
  restoreOwnWorkspaceSession,
  setStatus,
}: CollaborationInputs) {
  const {
    initialCollaborationConfig,
    setCollaborationRoom,
    setCollaborationPassword,
    collaborationName,
    collaborationMode,
    setCollaborationMode,
    setIsShareDialogOpen,
    isStartingShare,
    setIsStartingShare,
    setIsConnectDialogOpen,
    connectInviteValue,
    setConnectInviteValue,
    isStartingConnect,
    setIsStartingConnect,
    setHasCopiedShareInvite,
    setShareUrl,
    setCollaborationState,
    setHostStoppedSharing,
    collaborationColor,
    collaborationControllerRef,
    shareCopyResetTimeoutRef,
    lastCollaborationCursorRef,
    collaborationView,
  } = collaboration;

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    try {
      window.localStorage.setItem(
        COLLAB_STORAGE_KEY,
        JSON.stringify(
          buildPersistedCollaborationSettings({
            name: collaborationName,
            color: collaborationColor,
          }),
        ),
      );
    } catch (error) {
      logClient("collaboration:storage:write:error", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [collaborationColor, collaborationName]);

  const shareEndedHandlerRef = useCollaborationController({
    collaboration,
    projectSnapshotRef,
    dispatchProjectHistory,
    setIsPlaying,
    stopTimelineAudibleScrub,
    setDragPreviewClips,
    setDragState,
    setPendingSelection,
    setTimelineDragState,
    resolvePeerMedia,
    abortPeerMediaTransfers,
  });

  useEffect(() => {
    collaborationControllerRef.current?.updateUser({
      name: collaborationName.trim() || initialCollaborationConfig.name,
      color: collaborationColor,
    });
  }, [
    collaborationColor,
    collaborationControllerRef,
    collaborationName,
    initialCollaborationConfig.name,
  ]);

  useCollaborationCursor({
    appShellRef,
    collaborationControllerRef,
    collaborationMode,
    lastCollaborationCursorRef,
  });

  useEffect(() => {
    collaborationControllerRef.current?.pushState(projectState);
  }, [collaborationControllerRef, projectState]);

  // Shows the top bar "Copied" badge for a few seconds after a copy.
  function showShareCopiedBadge() {
    setHasCopiedShareInvite(true);
    if (shareCopyResetTimeoutRef.current !== null) {
      window.clearTimeout(shareCopyResetTimeoutRef.current);
    }
    shareCopyResetTimeoutRef.current = window.setTimeout(() => {
      setHasCopiedShareInvite(false);
    }, 4500);
  }

  async function handleStartShare() {
    if (typeof window === "undefined" || isStartingShare) {
      return;
    }

    const roomName = collaborationView.pendingShareRoom;
    // Every share gets its own secret, so y-webrtc encrypts signaling and
    // only peers holding the invite can join.
    const shareSecret = generateShareSecret();
    setIsStartingShare(true);
    setHasCopiedShareInvite(false);
    setShareUrl("");

    try {
      setHostStoppedSharing(false);
      setCollaborationRoom(roomName);
      setCollaborationPassword(shareSecret);
      setCollaborationMode("sharing");

      const { url: inviteUrl, localOnly } = buildPublicShareUrl(
        roomName,
        shareSecret,
        {
          origin: window.location.origin,
          pathname: window.location.pathname,
          publicAppUrl: import.meta.env.VITE_PUBLIC_APP_URL,
        },
      );
      // Kept whether or not the copy below works, so the Copy share link
      // buttons can copy it again for the rest of the session.
      setShareUrl(inviteUrl);

      try {
        await navigator.clipboard.writeText(inviteUrl);
        showShareCopiedBadge();
        setStatus(
          localOnly
            ? "Invite copied, but it only works on this computer or network. Share from the deployed app to invite others. Click Stop Share to disconnect."
            : "Public sharing is live. Invite copied. Click Stop Share to disconnect.",
        );
      } catch (error) {
        setStatus(shareCopyFailedStatus(error));
      }

      setIsShareDialogOpen(false);
    } finally {
      setIsStartingShare(false);
    }
  }

  function handleStopShare() {
    // Guests are told the share ended, so they leave the room instead of
    // waiting in it for the host to come back.
    collaborationControllerRef.current?.endShare();
    collaborationControllerRef.current = null;
    setCollaborationState(IDLE_COLLABORATION_STATE);
    setCollaborationMode("idle");
    // The next share gets a fresh room, so a guest that missed the end of
    // this one can't rejoin it and overwrite the host's project.
    setCollaborationRoom("");
    setCollaborationPassword("");
    setShareUrl("");
    setStatus("Public sharing stopped. Signaling socket disconnected.");
  }

  // Leaves the share and goes back to this browser's own session, which
  // was saved before joining, so later edits are saved again. `status`
  // says why the share ended.
  function leaveJoinedRoom(status: string, hostStopped = false) {
    forgetJoinedRoom();
    const href = removeInviteParams(window.location.href);
    if (href) {
      window.history.replaceState(window.history.state, "", href);
    }
    collaborationControllerRef.current?.destroy();
    collaborationControllerRef.current = null;
    setCollaborationState(IDLE_COLLABORATION_STATE);
    setCollaborationMode("idle");
    // Sharing later starts a room of this tab's own, not the one it left.
    setCollaborationRoom("");
    setCollaborationPassword("");
    setHostStoppedSharing(hostStopped);
    void restoreOwnWorkspaceSession().then((restored) =>
      setStatus(
        restored
          ? `${status} Your own session is back.`
          : `${status} Started a new session of your own.`,
      ),
    );
  }

  function handleDisconnectConnection() {
    leaveJoinedRoom("Disconnected from the shared session.");
  }

  shareEndedHandlerRef.current = () => {
    leaveJoinedRoom("The host stopped sharing.", true);
  };

  async function handleConnectToShare() {
    if (isStartingConnect) {
      return;
    }

    setIsStartingConnect(true);
    try {
      const invite = parseCollaborationInvite(connectInviteValue);
      // Save this browser's own session before the shared one replaces it.
      await flushWorkspaceSession();
      viewingSharedSessionRef.current = true;
      rememberJoinedRoom(invite.room, invite.password);
      window.history.replaceState(
        window.history.state,
        "",
        withJoinedRoom(window.location.href, invite.room),
      );
      setHostStoppedSharing(false);
      setCollaborationRoom(invite.room);
      setCollaborationPassword(invite.password);
      setCollaborationMode("connected");
      setIsConnectDialogOpen(false);
      setConnectInviteValue("");
      setStatus(`Connecting to collaboration room "${invite.room}".`);
    } catch (error) {
      setStatus(
        `Unable to connect with that invite: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setIsStartingConnect(false);
    }
  }

  return {
    showShareCopiedBadge,
    handleStartShare,
    handleStopShare,
    handleDisconnectConnection,
    handleConnectToShare,
  };
}
