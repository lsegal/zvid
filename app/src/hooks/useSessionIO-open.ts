import { AlsImportError, isAlsFilename } from "../als-import";
import { sessionToProject } from "../app/session-project.ts";
import { secondsToQuarters } from "../app/timeline-math.ts";
import { logClient } from "../app/util.ts";
import { isArrangementEmptyStateDismissedOnOpen } from "../arrangement-empty-state.ts";
import { getDefaultLaneId } from "../fx-chain";
import { getHarness } from "../harness";
import { restoreMediaRanges } from "../media-range.ts";
import { resolveSampleMediaRefs } from "../sample/sample-manifest.ts";
import { SAMPLE_MANIFESTS } from "../sample/samples.ts";
import { normalizeSession, type SessionOpenResponse } from "../session";
import { createSessionLibraryId } from "../session-library.ts";
import { readSessionMediaRanges } from "../session-save.ts";
import type { SessionIOInputs } from "./useSessionIO-context.ts";
import { loadOpenedSessionMedia } from "./useSessionIO-open-media.ts";
import {
  applyOpenedProject,
  fallbackMediaItem,
  type OpenedSelection,
  openedImportNotice,
  openedLanes,
  openedSessionSource,
} from "./useSessionIO-open-state.ts";

// Replaces the project with an opened session and starts loading its media.
export async function applyOpenedSessionPayload(
  inputs: SessionIOInputs,
  opened: SessionOpenResponse,
  selection: OpenedSelection,
  // Whether the session gets its own Sessions library entry.
  record = true,
) {
  const payload = {
    ...opened,
    mediaRefs: resolveSampleMediaRefs(opened.mediaRefs, SAMPLE_MANIFESTS),
  };
  inputs.claimWorkspaceSession();
  const library = record ? { libraryId: createSessionLibraryId() } : {};
  inputs.setSessionSource(openedSessionSource(payload, selection, library));
  const existingRefs = payload.mediaRefs.filter((ref) => ref.exists);
  const missingRefs = payload.mediaRefs.filter((ref) => !ref.exists);
  const { session, clipsWithoutFile } = normalizeSession(payload.session);
  const placeholderMedia = restoreMediaRanges(
    payload.mediaRefs.map(fallbackMediaItem),
    readSessionMediaRanges(session),
  );
  logClient("openSession:mediaRefs", {
    total: payload.mediaRefs.length,
    existing: existingRefs.length,
    missing: missingRefs.length,
  });

  if (clipsWithoutFile.length) {
    logClient("openSession:clipsWithoutFile", { clips: clipsWithoutFile });
  }

  const project = sessionToProject(session, placeholderMedia);
  // A stale selection from the previous session would dismiss the empty
  // arrangement's call to action as soon as it appears.
  inputs.setSelectedClipId(undefined);
  // The previous session's row heights would carry over to the opened
  // session's rows with the same ids (#2233).
  inputs.resetRowHeights();
  inputs.setArrangementEmptyStateDismissed(
    isArrangementEmptyStateDismissedOnOpen(project.arrangementClips.length),
  );
  logClient("openSession:project", {
    clips: project.arrangementClips.length,
    lanes: project.lanes.length,
    sourceTracks: project.sourceTracks.length,
  });

  inputs.commitProjectChange("Open session", (current) =>
    applyOpenedProject(current, {
      payload,
      session,
      project,
      placeholderMedia,
    }),
  );
  // A session opened from a file is saved as it stands. A sample or an
  // imported Live set has never been saved as a session.
  inputs.setHasUnsavedChanges(
    selection.kind === "sample" || Boolean(payload.alsImport),
  );
  inputs.setDragPreviewClips(null);
  inputs.setPendingSelection(null);
  inputs.setImportNotice(openedImportNotice(payload, clipsWithoutFile));

  const preferredClip = project.arrangementClips.find(
    (clip) => clip.id === project.selectedClipId,
  );
  inputs.setSelectedClipId(preferredClip?.id);
  inputs.setSelectedLaneId(
    preferredClip?.laneId ??
      getDefaultLaneId(openedLanes(project), project.effects),
  );
  inputs.setPlayheadQ(
    secondsToQuarters(project.playPositionFrames / project.fps, project.bpm),
  );
  loadOpenedSessionMedia(inputs, {
    sessionName: payload.sessionName,
    existingRefs,
    missingRefs,
    overlapNote: project.overlapNote,
  });
}

// A failed Live set import is reported in the import notice, since the
// status line alone is easy to miss.
function reportOpenFailure(
  inputs: SessionIOInputs,
  selectionName: string | undefined,
  error: unknown,
) {
  const prefix = "Open failed";
  const message = error instanceof Error ? error.message : String(error);
  // The status line only has room for the message, so log the stack to
  // keep the failing call site visible.
  logClient("openSession:error", {
    prefix,
    selectionName,
    message,
    stack: error instanceof Error ? error.stack : undefined,
  });
  inputs.setStatus(`${prefix}: ${message}`);
  if (
    error instanceof AlsImportError ||
    (selectionName && isAlsFilename(selectionName))
  ) {
    inputs.setImportNotice({
      tone: "error",
      title: `Could not open ${selectionName ?? "the Live set"}`,
      lines: [message],
    });
  }
}

// Asks for a session and opens it.
export async function openPickedSession(inputs: SessionIOInputs) {
  if (inputs.refuseReadOnlyEdit()) {
    return;
  }

  const harness = getHarness();
  let selectionName: string | undefined;
  try {
    const selection = await harness.pickSession();
    if (!selection) {
      return;
    }
    selectionName =
      selection.kind === "file" ? selection.file.name : selection.name;
    inputs.setStatus(`Opening ${selectionName}...`);
    const payload = await harness.openSession(selection);
    await applyOpenedSessionPayload(inputs, payload, selection);
  } catch (error) {
    reportOpenFailure(inputs, selectionName, error);
  }
}
