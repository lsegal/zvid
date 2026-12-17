import { useEffect, useState } from "react";
import type { ExportState } from "../app/types.ts";
import { getHarness } from "../harness";

// The Export button's label while an export runs: its percentage, or the
// phase it is in until the percentage is known.
function exportingLabel(exportState: ExportState) {
  if (exportState.progress !== null) {
    return `${exportState.progress}%`;
  }
  if (exportState.phase === "muxing") {
    return "Muxing...";
  }
  return exportState.phase === "decoding-audio" ? "Audio..." : "Render...";
}

// Whether an export is running, its progress, and the Export button label
// that shows it. App calls this early, since App reads `isExporting`.
export function useExportState() {
  const [isExporting, setIsExporting] = useState(false);
  const [exportState, setExportState] = useState<ExportState>({
    phase: "idle",
    progress: null,
    detail: "",
  });

  function updateExportState(
    phase: ExportState["phase"],
    detail: string,
    progress: number | null = null,
  ) {
    setExportState({ phase, detail, progress });
  }

  const exportButtonLabel = isExporting
    ? exportingLabel(exportState)
    : "Export";

  return {
    isExporting,
    setIsExporting,
    setExportState,
    updateExportState,
    exportButtonLabel,
  };
}

// Closing the window mid-export asks first, since it would cancel it.
export function useConfirmCloseWhileExporting(isExporting: boolean) {
  useEffect(() => {
    if (!isExporting) {
      return;
    }
    return getHarness().guardWindowClose?.(
      "An export is still running. Closing the window cancels it. Close anyway?",
    );
  }, [isExporting]);
}
