import type { Dispatch, SetStateAction } from "react";
import type { ExportState } from "../app/types.ts";
import { exportExtension } from "../export-options.ts";
import { getHarness, type SaveTarget } from "../harness";
import type { ExportProgress } from "../harness/contracts";
import {
  EXPORT_CONTAINER_LABELS,
  type exportContainer,
} from "../session-settings";
import { errorMessage, isAbort } from "./useExport-render.ts";
import type {
  ExportActivity,
  ExportDialogPhase,
  ExportOutcome,
  ExportSnapshot,
} from "./useExport-types.ts";

// The state an export reports into while it runs.
export type ExportRunContext = {
  setStatus: Dispatch<SetStateAction<string>>;
  setMessage: Dispatch<SetStateAction<string>>;
  setSnapshot: Dispatch<SetStateAction<ExportSnapshot | null>>;
  setSecondsLeft: Dispatch<SetStateAction<number | undefined>>;
  setPhase: Dispatch<SetStateAction<ExportDialogPhase>>;
  setProgress: Dispatch<SetStateAction<ExportProgress | null>>;
  setSavedTarget: Dispatch<SetStateAction<SaveTarget | null>>;
  setExportedFile: Dispatch<SetStateAction<File | null>>;
  setUnseenResult: Dispatch<SetStateAction<ExportActivity | null>>;
  setIsExporting: Dispatch<SetStateAction<boolean>>;
  setExportState: Dispatch<SetStateAction<ExportState>>;
  updateExportState: (
    phase: ExportState["phase"],
    detail: string,
    progress?: number | null,
  ) => void;
  abortRef: { current: AbortController | null };
  openRef: { current: boolean };
  isPlayingRef: { current: boolean };
};

// Where the export is saved: `preparedTarget`, or else wherever the harness
// asks the user to save it. Resolves to how the export ended when it can't
// be saved anywhere.
export async function prepareExportTarget(
  ctx: ExportRunContext,
  exportName: string,
  container: ReturnType<typeof exportContainer>,
  preparedTarget: SaveTarget | undefined,
): Promise<{ saveTarget: SaveTarget } | { outcome: ExportOutcome }> {
  try {
    const nextSaveTarget =
      preparedTarget ??
      (await getHarness().prepareSave(exportName, {
        mimeType: `video/${container}`,
        extensions: [exportExtension(container)],
        description: `${EXPORT_CONTAINER_LABELS[container]} video`,
      }));
    if (!nextSaveTarget) {
      ctx.setStatus("Export canceled before rendering.");
      return { outcome: { kind: "canceled" } };
    }
    return { saveTarget: nextSaveTarget };
  } catch (error) {
    const message = errorMessage(error);
    if (isAbort(error)) {
      ctx.setStatus("Export canceled before rendering.");
      return { outcome: { kind: "canceled" } };
    }

    ctx.setStatus(`Failed to prepare export destination: ${message}`);
    ctx.setMessage(`Failed to prepare export destination: ${message}`);
    return {
      outcome: {
        kind: "failed",
        message: `Failed to prepare export destination: ${message}`,
      },
    };
  }
}
