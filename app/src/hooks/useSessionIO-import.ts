import { PALETTE } from "../app/constants.ts";
import {
  buildStandaloneProject,
  makesStandaloneClip,
  patchProjectState,
} from "../app/session-project.ts";
import type { ProjectState } from "../app/types.ts";
import { pluralize } from "../app/util.ts";
import { addDefaultGain } from "../default-gain.ts";
import { ensureGlobalOrder, ensureLayerLayouts } from "../fx-stack";
import { getHarness } from "../harness";
import {
  type MediaItem,
  rejectMalformedLuts,
  toShareableMediaItem,
} from "../media";
import type { SessionIOInputs } from "./useSessionIO-context.ts";

// Builds a fresh standalone timeline from the imported media.
function applyStandaloneImport(
  current: ProjectState,
  nextMedia: MediaItem[],
  standalone: ReturnType<typeof buildStandaloneProject>,
) {
  return patchProjectState(current, {
    mediaItems: nextMedia,
    lanes: standalone.lanes,
    // Each clip of media with sound gets its Gain.
    effects: addDefaultGain(
      ensureGlobalOrder(
        ensureLayerLayouts(
          current.effects,
          standalone.lanes.map((lane) => lane.id),
        ),
      ),
      {
        clips: standalone.arrangementClips,
        sourceSpans: standalone.sourceSpans,
      },
      nextMedia,
    ),
    sourceTracks: standalone.sourceTracks,
    sourceSpans: standalone.sourceSpans,
    clips: standalone.arrangementClips,
    canvasWidth: standalone.canvasWidth,
    canvasHeight: standalone.canvasHeight,
    ...(standalone.fps && { fps: standalone.fps }),
    projectDurationFrames: undefined,
    sourceTracksLocked: false,
  });
}

// Adds analyzed media to the project, starting a standalone timeline when
// no session is open.
function commitImportedMedia(inputs: SessionIOInputs, analyzed: MediaItem[]) {
  const sharedAnalyzed = analyzed.map((item) => toShareableMediaItem(item));
  const nextMedia = [...inputs.projectMediaItems, ...sharedAnalyzed];
  // Images and LUTs make no clips here, so importing only those keeps
  // the timeline; images are dropped onto source tracks instead.
  if (inputs.sessionName || !analyzed.some(makesStandaloneClip)) {
    inputs.commitProjectChange("Import media", (current) =>
      patchProjectState(current, {
        mediaItems: nextMedia,
      }),
    );
    return;
  }
  const standalone = buildStandaloneProject(nextMedia);
  inputs.commitProjectChange("Import media", (current) =>
    applyStandaloneImport(current, nextMedia, standalone),
  );
  inputs.setDragPreviewClips(null);
  inputs.setSelectedClipId(standalone.arrangementClips[0]?.id);
  inputs.setPendingSelection(null);
}

// Asks for media files, analyzes them and adds them to the project.
export async function importPickedMedia(inputs: SessionIOInputs) {
  const { setStatus } = inputs;
  if (inputs.refuseReadOnlyEdit()) {
    return;
  }

  const harness = getHarness();
  const selection = await harness.pickMedia();
  if (!selection) {
    return;
  }

  try {
    const itemCount =
      selection.kind === "files"
        ? selection.files.length
        : selection.refs.length;
    setStatus(`Analyzing ${pluralize(itemCount, "imported media file")}...`);
    const nextPaletteIndex = inputs.mediaItems.length;
    const { accepted: analyzed, message: rejected } = rejectMalformedLuts(
      await harness.analyzeMedia(selection, PALETTE, nextPaletteIndex),
    );
    if (!analyzed.length) {
      setStatus(rejected ?? "No media imported.");
      return;
    }
    commitImportedMedia(inputs, analyzed);

    inputs.seedLocalMediaItems(analyzed);
    void inputs.cacheLocalMediaItems(analyzed);
    setStatus(
      [`Imported ${pluralize(analyzed.length, "media file")}.`, rejected]
        .filter(Boolean)
        .join(" "),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setStatus(`Media import failed: ${message}`);
  }
}
