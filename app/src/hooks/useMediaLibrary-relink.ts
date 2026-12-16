import { useState } from "react";
import { adoptedMediaFormatNotes } from "../app/media-session-format.ts";
import { hydrateProjectMedia } from "../app/session-project.ts";
import type { AdoptMediaResult, ProjectState } from "../app/types.ts";
import { logClient, pluralize } from "../app/util.ts";
import type { MediaItem } from "../media";
import {
  createMediaRelinker,
  type MediaRelinkCandidate,
} from "../media-relink";
import {
  matchOfflineMedia,
  type OfflineMediaEntry,
  type RelinkReport,
} from "../relink";
import type { AdoptOptions } from "./useMediaLibrary-adopt.ts";

export type MediaRelinkInputs = {
  projectSnapshotRef: { current: ProjectState };
  offlineMedia: OfflineMediaEntry[];
  mediaItemsById: Map<string, MediaItem>;
  adoptMediaBlob: (
    mediaId: string,
    blob: Blob,
    options?: AdoptOptions,
  ) => Promise<AdoptMediaResult>;
  setStatus: (status: string) => void;
};

function relinkStatus(linked: number, report: RelinkReport, notes: string[]) {
  return [
    `Linked ${pluralize(linked, "media file")}.`,
    report.remainingOffline > 0
      ? `${pluralize(report.remainingOffline, "media file")} still offline.`
      : "All media is online.",
    ...notes,
  ].join(" ");
}

// Relinking offline media, with the media being relinked.
export function useMediaRelinking({
  projectSnapshotRef,
  offlineMedia,
  mediaItemsById,
  adoptMediaBlob,
  setStatus,
}: MediaRelinkInputs) {
  const [relinkingMediaIds, setRelinkingMediaIds] = useState<
    ReadonlySet<string>
  >(() => new Set());

  function updateRelinkingMediaIds(ids: string[], relinking: boolean) {
    setRelinkingMediaIds((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (relinking) {
          next.add(id);
        } else {
          next.delete(id);
        }
      }
      return next;
    });
  }

  // Rows show a spinner from the moment a batch starts until their own file
  // has been verified and adopted, so progress is visible item by item.
  // Collects what reading each linked file found into `analyzed`.
  function createOfflineMediaRelinker(analyzed: MediaItem[]) {
    return createMediaRelinker({
      offlineMedia,
      mediaItemsById,
      adoptMediaBlob: async (mediaId, blob, options) => {
        try {
          const result = await adoptMediaBlob(mediaId, blob, options);
          if (result.analyzed) {
            analyzed.push(result.analyzed);
          }
          return result;
        } finally {
          updateRelinkingMediaIds([mediaId], false);
        }
      },
      log: logClient,
    });
  }

  // Links offline media with `relink` and reports it, replacing a status
  // that still says the session's media is offline. Linked takes that set a
  // pending canvas add the note an import gives when their sizes differ.
  async function relinkAndReport(
    relink: (
      relinker: ReturnType<typeof createOfflineMediaRelinker>,
    ) => Promise<RelinkReport>,
  ) {
    const before = projectSnapshotRef.current;
    const analyzed: MediaItem[] = [];
    const report = await relink(createOfflineMediaRelinker(analyzed));
    const linked = report.outcomes.filter(
      (outcome) => outcome.status === "linked",
    ).length;
    if (!linked) {
      return report;
    }
    const notes = adoptedMediaFormatNotes(
      before,
      hydrateProjectMedia(before, analyzed),
    );
    setStatus(relinkStatus(linked, report, notes));
    return report;
  }

  async function relinkMarked(
    ids: string[],
    relink: Parameters<typeof relinkAndReport>[0],
  ) {
    updateRelinkingMediaIds(ids, true);
    try {
      return await relinkAndReport(relink);
    } finally {
      updateRelinkingMediaIds(ids, false);
    }
  }

  async function relinkOfflineMedia(candidates: MediaRelinkCandidate[]) {
    const { matches } = matchOfflineMedia(
      offlineMedia.map((entry) => entry.item),
      candidates,
    );
    return relinkMarked(
      matches.map(({ item }) => item.id),
      (relinker) => relinker.relinkMedia(candidates),
    );
  }

  async function relinkOfflineMediaItem(
    itemId: string,
    candidate: MediaRelinkCandidate,
  ) {
    return relinkMarked([itemId], (relinker) =>
      relinker.relinkMediaItem(itemId, candidate),
    );
  }

  return { relinkingMediaIds, relinkOfflineMedia, relinkOfflineMediaItem };
}
