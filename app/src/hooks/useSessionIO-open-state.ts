import { formatAlsImportSummary } from "../als-import";
import { DEFAULT_LANES, PALETTE } from "../app/constants.ts";
import {
  patchProjectState,
  type sessionToProject,
} from "../app/session-project.ts";
import type { ProjectState } from "../app/types.ts";
import type { ImportNoticeContent } from "../components/ImportNotice";
import type { SessionSelection } from "../harness";
import {
  buildFallbackMediaItem,
  type MediaItem,
  toShareableMediaItem,
} from "../media";
import {
  formatClipsWithoutFile,
  type ProjectSession,
  type ServerMediaRef,
  type SessionOpenResponse,
} from "../session";
import { lacksSessionFormat } from "../session-format.ts";
import type { WorkspaceSessionSource } from "../workspace-session.ts";

// What an opened session was picked as; a sample opens as an editable copy.
export type OpenedSelection = SessionSelection | { kind: "sample" };

export type OpenedProject = ReturnType<typeof sessionToProject>;

// The placeholder media item for a ref, colored by its place in the list.
export function fallbackMediaItem(ref: ServerMediaRef, index: number) {
  return buildFallbackMediaItem(
    ref,
    PALETTE[index % PALETTE.length] ?? PALETTE[0],
  );
}

// Where the opened session is saved back to. A sample or an imported Live
// set has no file of its own, so saving it asks where to save.
export function openedSessionSource(
  payload: SessionOpenResponse,
  selection: OpenedSelection,
  library: { libraryId?: string },
): WorkspaceSessionSource {
  const name = payload.sessionName;
  if (payload.alsImport || selection.kind === "sample") {
    return { kind: "import", name, ...library };
  }
  if (selection.kind === "path") {
    return { kind: "path", name, path: selection.path, ...library };
  }
  return { kind: selection.kind, name, ...library };
}

export function openedLanes(project: OpenedProject) {
  return project.lanes.length ? project.lanes : DEFAULT_LANES;
}

// Replaces the current project with the opened session.
export function applyOpenedProject(
  current: ProjectState,
  opened: {
    payload: SessionOpenResponse;
    session: ProjectSession;
    project: OpenedProject;
    placeholderMedia: MediaItem[];
  },
) {
  const { payload, session, project, placeholderMedia } = opened;
  return patchProjectState(current, {
    sessionName: payload.sessionName,
    mediaItems: placeholderMedia.map((item) => toShareableMediaItem(item)),
    bpm: project.bpm,
    fps: project.fps,
    canvasWidth: project.canvasWidth,
    canvasHeight: project.canvasHeight,
    encoding: project.encoding,
    timelineMode: project.displaySeconds ? "timecode" : "musical",
    snapEnabled: project.snapToBeat,
    signatureId: project.signatureId,
    zoom: project.zoom,
    lanes: openedLanes(project),
    sourceTracks: project.sourceTracks,
    sourceSpans: project.sourceSpans,
    clips: project.arrangementClips,
    effects: project.effects,
    projectDurationFrames: project.projectDurationFrames,
    // An imported set whose takes were not read keeps the fallback
    // canvas until they come online.
    mediaFormatPending: payload.alsImport
      ? lacksSessionFormat(session) || undefined
      : undefined,
    sourceTracksLocked: project.sourceTracksLocked,
    keyMappings: project.keyMappings,
    midiMappings: project.midiMappings,
  });
}

// The notice summarizing an imported Live set or clips that lost their file.
export function openedImportNotice(
  payload: SessionOpenResponse,
  clipsWithoutFile: string[],
): ImportNoticeContent | null {
  const clipsWithoutFileLines = clipsWithoutFile.length
    ? [formatClipsWithoutFile(clipsWithoutFile)]
    : [];
  if (payload.alsImport) {
    return {
      tone:
        payload.alsImport.noLayersVideo || clipsWithoutFile.length
          ? "warning"
          : "summary",
      title: `Imported ${payload.sessionName}`,
      lines: [
        ...formatAlsImportSummary(payload.alsImport, payload.sessionName),
        ...clipsWithoutFileLines,
      ],
    };
  }
  return clipsWithoutFile.length
    ? {
        tone: "warning",
        title: `Opened ${payload.sessionName}`,
        lines: clipsWithoutFileLines,
      }
    : null;
}
