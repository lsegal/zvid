import type { Dispatch, SetStateAction } from "react";
import { logClient } from "../app/util.ts";
import { shareFile } from "../export-share.ts";
import { canRevealSavedFile, getHarness, type SaveTarget } from "../harness";
import { errorMessage } from "./useExport-render.ts";

// Shows the saved export in the file manager, where the harness can.
export function revealExportedFile(
  savedTarget: SaveTarget | null,
  setStatus: Dispatch<SetStateAction<string>>,
) {
  const harness = getHarness();
  if (!canRevealSavedFile(harness, savedTarget)) {
    return;
  }
  harness.revealSavedFile?.(savedTarget).catch((error: unknown) => {
    const message = errorMessage(error);
    setStatus(`Failed to reveal ${savedTarget.filename}: ${message}`);
    logClient("export:reveal:error", { message });
  });
}

// Shares the exported file as it was saved. Where files can't be shared,
// the web downloads it instead; the desktop app offers no Share then.
export function shareExportedFile(
  file: File | null,
  report: (message: string) => void,
) {
  if (!file) {
    return;
  }
  shareFile(file)
    .then((outcome) =>
      outcome === "unsupported"
        ? getHarness().saveBlob(file, {
            kind: "download",
            filename: file.name,
          })
        : undefined,
    )
    .catch((error: unknown) => {
      const message = errorMessage(error);
      report(`Failed to share ${file.name}: ${message}`);
      logClient("export:share:error", { message });
    });
}
