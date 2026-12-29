import { useCallback, useEffect, useRef } from "react";
import {
  getCollaborationRole,
  getSessionIceServers,
  IDLE_COLLABORATION_STATE,
  parseSignalingUrls,
  SIGNALING_ENDPOINT_POLICY,
} from "../app/collaboration-config.ts";
import { INITIAL_PROJECT_STATE } from "../app/constants.ts";
import type { ProjectState } from "../app/types.ts";
import { logClient } from "../app/util.ts";
import {
  type CollaborationController,
  createCollaborationController,
} from "../collaboration";
import { sanitizeRemoteMediaItems } from "../collaboration-remote-media.ts";
import {
  migrateEffectAnimation,
  migrateEffectModulation,
  migrateMainAudio,
  migrateRenamedEffects,
  stripClipSelectionFlags,
  stripLegacySnapMode,
} from "../project-state-compat.ts";
import type { CollaborationInputs } from "./useCollaboration.ts";

export type CollaborationControllerInputs = Pick<
  CollaborationInputs,
  | "collaboration"
  | "projectSnapshotRef"
  | "dispatchProjectHistory"
  | "setIsPlaying"
  | "stopTimelineAudibleScrub"
  | "setDragPreviewClips"
  | "setDragState"
  | "setPendingSelection"
  | "setTimelineDragState"
  | "resolvePeerMedia"
  | "abortPeerMediaTransfers"
>;

// Connects the collaboration controller for the current room and mode, and
// applies the project state peers send. Returns the ref the caller sets to
// what happens when the host ends the share this tab joined.
export function useCollaborationController({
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
}: CollaborationControllerInputs) {
  const {
    initialCollaborationConfig,
    collaborationRoom,
    collaborationPassword,
    collaborationSignaling,
    collaborationName,
    collaborationMode,
    setCollaborationState,
    setCollaborationIceServers,
    collaborationColor,
    collaborationControllerRef,
  } = collaboration;

  const applyRemoteProjectState = useCallback(
    (remoteSnapshot: ProjectState) => {
      const migrated = stripLegacySnapMode(
        stripClipSelectionFlags(migrateMainAudio(remoteSnapshot)),
      );
      // A peer on an older build still sends renamed effects' old names,
      // and animation or modulation settings in an older shape.
      // A peer's media paths name files on its disk, not this one's, so
      // only this machine's own paths are kept (see
      // collaboration-remote-media.ts).
      const snapshot = {
        ...migrated,
        mediaItems: sanitizeRemoteMediaItems(
          migrated.mediaItems,
          projectSnapshotRef.current.mediaItems,
        ),
        effects: migrateEffectModulation(
          migrateEffectAnimation(migrateRenamedEffects(migrated.effects)),
        ),
      };
      if (
        JSON.stringify(projectSnapshotRef.current) === JSON.stringify(snapshot)
      ) {
        return;
      }

      setIsPlaying(false);
      stopTimelineAudibleScrub();
      setDragPreviewClips(null);
      setDragState(null);
      setPendingSelection(null);
      setTimelineDragState(null);
      dispatchProjectHistory({ type: "replace", snapshot });
    },
    [
      dispatchProjectHistory,
      projectSnapshotRef,
      setDragPreviewClips,
      setDragState,
      setIsPlaying,
      setPendingSelection,
      setTimelineDragState,
      stopTimelineAudibleScrub,
    ],
  );

  // Set by the caller each render, so the controller effect doesn't restart
  // when the handler changes.
  const shareEndedHandlerRef = useRef<() => void>(() => {});

  useEffect(() => {
    const roomName = collaborationRoom.trim();
    if (collaborationMode === "idle" || !roomName) {
      abortPeerMediaTransfers();
      collaborationControllerRef.current?.destroy();
      collaborationControllerRef.current = null;
      return;
    }

    let canceled = false;
    let controller: CollaborationController<ProjectState> | null = null;
    void getSessionIceServers().then((iceServers) => {
      if (canceled) {
        return;
      }
      setCollaborationIceServers(iceServers);
      try {
        controller = createCollaborationController<ProjectState>({
          roomName,
          password: collaborationPassword.trim(),
          signalingUrls: parseSignalingUrls(collaborationSignaling),
          signalingPolicy: SIGNALING_ENDPOINT_POLICY,
          role: getCollaborationRole(collaborationMode),
          iceServers,
          log: logClient,
          initialState: INITIAL_PROJECT_STATE,
          bootstrapState: projectSnapshotRef.current,
          user: {
            name: collaborationName.trim() || initialCollaborationConfig.name,
            color: collaborationColor,
          },
          onRemoteState: applyRemoteProjectState,
          onConnectionState: setCollaborationState,
          onShareEnded: () => shareEndedHandlerRef.current(),
          resolveMedia: resolvePeerMedia,
        });
      } catch (error) {
        // A room without a valid share secret is never joined unencrypted.
        const message = error instanceof Error ? error.message : String(error);
        logClient("collaboration:room:refused", { message });
        setCollaborationState({
          ...IDLE_COLLABORATION_STATE,
          diagnostics: {
            ...IDLE_COLLABORATION_STATE.diagnostics,
            lastError: message,
          },
        });
        return;
      }
      collaborationControllerRef.current = controller;
    });

    return () => {
      canceled = true;
      if (controller && collaborationControllerRef.current === controller) {
        collaborationControllerRef.current = null;
      }
      abortPeerMediaTransfers();
      controller?.destroy();
    };
  }, [
    abortPeerMediaTransfers,
    applyRemoteProjectState,
    collaborationColor,
    collaborationControllerRef,
    collaborationName,
    collaborationPassword,
    collaborationRoom,
    collaborationSignaling,
    initialCollaborationConfig.name,
    collaborationMode,
    projectSnapshotRef,
    resolvePeerMedia,
    setCollaborationIceServers,
    setCollaborationState,
  ]);

  return shareEndedHandlerRef;
}
