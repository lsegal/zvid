import { PALETTE } from "../app/constants.ts";
import { hydrateProjectMedia } from "../app/session-project.ts";
import type { SessionMediaCheck } from "../app/types.ts";
import { logClient, pluralize } from "../app/util.ts";
import { getHarness } from "../harness";
import { toShareableMediaItem } from "../media";
import type { ServerMediaRef } from "../session";
import { fallbackMediaItem } from "./useSessionIO-open-state.ts";
import type { SessionIOInputs } from "./useSessionIO-context.ts";

type OpenedMedia = {
  sessionName: string;
  existingRefs: ServerMediaRef[];
  missingRefs: ServerMediaRef[];
  overlapNote: string;
};

// Seeds the opened session's media, then checks offline refs against the
// media cache and analyzes the ones on disk in the background.
export function loadOpenedSessionMedia(
  inputs: SessionIOInputs,
  media: OpenedMedia,
) {
  const { existingRefs, missingRefs, sessionName, overlapNote } = media;
  inputs.seedLocalMediaItems(
    existingRefs.map((ref, index) => ({
      ...fallbackMediaItem(ref, index),
      previewUrl: ref.url,
      availability: "ready",
    })),
  );

  // Offline refs may still be restored from the media cache by the
  // hydration effect; report the outcome once every ref has settled.
  const pendingOfflineIds = missingRefs
    .map((ref) => ref.id)
    .filter((id) => !inputs.localMediaOverridesRef.current[id]?.previewUrl);
  const mediaCheck: SessionMediaCheck = {
    sessionName,
    pendingIds: new Set(pendingOfflineIds),
    restored: 0,
    offline: 0,
    analyzingFromDisk: existingRefs.length > 0,
    hydratedFromDisk: existingRefs.length > 0,
    overlapNote,
  };
  inputs.sessionMediaCheckRef.current = mediaCheck;

  if (existingRefs.length) {
    inputs.setStatus(
      `Loaded ${sessionName}. Hydrating ${pluralize(existingRefs.length, "media file")} in the background. ${overlapNote}`.trim(),
    );
    void analyzeOpenedMedia(inputs, existingRefs, mediaCheck);
  } else if (pendingOfflineIds.length) {
    inputs.setStatus(
      `Loaded ${sessionName}. Checking the media cache for ${pluralize(pendingOfflineIds.length, "offline media file")}... ${overlapNote}`.trim(),
    );
  } else {
    inputs.reportSessionMediaCheck();
  }
}

async function analyzeOpenedMedia(
  inputs: SessionIOInputs,
  existingRefs: ServerMediaRef[],
  mediaCheck: SessionMediaCheck,
) {
  try {
    const analyzedMedia = await getHarness().analyzeMedia(
      {
        kind: "refs",
        refs: existingRefs,
      },
      PALETTE,
      0,
    );
    logClient("openSession:analyzedMedia", {
      analyzed: analyzedMedia.length,
      degraded: 0,
    });
    inputs.seedLocalMediaItems(analyzedMedia);
    void inputs.cacheLocalMediaItems(analyzedMedia);
    inputs.hydrateProject((current) =>
      hydrateProjectMedia(
        current,
        analyzedMedia.map((item) => toShareableMediaItem(item)),
      ),
    );
    mediaCheck.analyzingFromDisk = false;
    inputs.reportSessionMediaCheck();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (inputs.sessionMediaCheckRef.current === mediaCheck) {
      inputs.sessionMediaCheckRef.current = null;
    }
    inputs.setStatus(`Session media hydration failed: ${message}`);
  }
}
