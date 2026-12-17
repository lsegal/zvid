import { readHydratableMedia } from "../app/media-hydration.ts";
import { basename, pluralize } from "../app/util.ts";
import type { ProjectExportOptions } from "../components/ProjectExportDialog";
import { getHarness, type SaveTarget } from "../harness";
import {
  buildProjectArchive,
  PROJECT_ARCHIVE_MIME_TYPE,
} from "../project-archive-export.ts";
import {
  PROJECT_FILE_EXTENSION,
  projectExportFilename,
  projectToSession,
} from "../session-save.ts";
import type { SessionIOInputs } from "./useSessionIO-context.ts";

// Asks where to write the archive; resolves to null when canceled or failed.
async function prepareExportTarget(
  inputs: SessionIOInputs,
): Promise<SaveTarget | null> {
  try {
    const saveTarget = await getHarness().prepareSave(
      projectExportFilename(inputs.sessionSource, inputs.sessionName),
      {
        mimeType: PROJECT_ARCHIVE_MIME_TYPE,
        extensions: [PROJECT_FILE_EXTENSION],
        description: "ZVID project",
      },
    );
    if (!saveTarget) {
      inputs.setStatus("Export canceled.");
    }
    return saveTarget ?? null;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      inputs.setStatus("Export canceled.");
      return null;
    }
    const message = error instanceof Error ? error.message : String(error);
    inputs.setStatus(`Failed to prepare export destination: ${message}`);
    return null;
  }
}

// Writes the project as a `.zvd` archive wherever the user picks, leaving
// the opened session's own file alone, with its linked media bundled when
// asked. Resolves to whether it was written. An export is a copy, not a
// save: only saving into Sessions clears the unsaved-changes flag.
export async function exportProjectArchive(
  inputs: SessionIOInputs,
  { includeMedia }: ProjectExportOptions,
) {
  const { setStatus } = inputs;
  const session = projectToSession(inputs.projectHistory.present, {
    playheadQ: inputs.playheadQRef.current,
    selectedClipId: inputs.selectedClipId,
  });

  // Asked first, while the Export click still counts as a user gesture
  // for the save picker.
  const saveTarget = await prepareExportTarget(inputs);
  if (!saveTarget) {
    return false;
  }

  const savedName =
    saveTarget.kind === "native-path" ? saveTarget.path : saveTarget.filename;
  let skipped: string[];
  try {
    setStatus(`Exporting ${savedName}...`);
    const archive = await buildProjectArchive({
      session,
      includeMedia,
      mediaItems: inputs.mediaItems,
      readMedia: async (item) => (await readHydratableMedia(item))?.blob,
    });
    skipped = archive.skipped;
    await getHarness().saveBlob(archive.blob, saveTarget);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setStatus(`Export failed: ${message}`);
    return false;
  }

  setStatus(
    skipped.length
      ? `Exported ${savedName} without ${pluralize(skipped.length, "offline media file")}: ${skipped.map((path) => basename(path)).join(", ")}.`
      : `Exported ${savedName}.`,
  );
  return true;
}
