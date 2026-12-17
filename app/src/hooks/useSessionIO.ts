import type { ProjectExportOptions } from "../components/ProjectExportDialog";
import type { SessionOpenResponse } from "../session";
import type { SessionIOInputs } from "./useSessionIO-context.ts";
import { exportProjectArchive } from "./useSessionIO-export.ts";
import { importPickedMedia } from "./useSessionIO-import.ts";
import {
  applyOpenedSessionPayload,
  openPickedSession,
} from "./useSessionIO-open.ts";

export type { SessionIOInputs } from "./useSessionIO-context.ts";

// Opens, imports and saves sessions and media through the harness.
export function useSessionIO(inputs: SessionIOInputs) {
  // Opens a bundled sample whose media is already in the media cache. The
  // sample opened on its own at startup stays out of the Sessions library.
  async function openSamplePayload(
    payload: SessionOpenResponse,
    record = true,
  ) {
    await applyOpenedSessionPayload(
      inputs,
      payload,
      { kind: "sample" },
      record,
    );
  }

  return {
    openSamplePayload,
    handleImport: () => importPickedMedia(inputs),
    handleOpenSession: () => openPickedSession(inputs),
    handleExportProject: (options: ProjectExportOptions) =>
      exportProjectArchive(inputs, options),
  };
}
