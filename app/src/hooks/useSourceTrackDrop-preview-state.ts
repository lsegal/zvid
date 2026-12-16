import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PALETTE } from "../app/constants.ts";
import type { SourceTrackDragPreview } from "../app/types.ts";
import {
  buildDraggedMediaKey,
  revokeObjectUrlIfNeeded,
  stripFilenameExtension,
} from "../app/util.ts";
import { getHarness } from "../harness";
import type { MediaItem } from "../media";
import { getSourceDropPreviewThumbnailRequests } from "../source-drop-preview.ts";
import { useThumbnailCache } from "../use-thumbnail-cache";
import {
  analyzedSourceTrackDragPreview,
  mediaSourceTrackDragPreview,
  pendingSourceTrackDragPreview,
  releasePreviewThumbnail,
} from "./useSourceTrackDrop-preview.ts";

// The preview card of media dragged over the source tracks: dragged files
// analyzed in the background, media from the Media drawer at once, and the
// In frames of the clips the drop creates.
export function useSourceTrackDragPreviewState(
  mediaItems: MediaItem[],
  bpm: number,
) {
  const [sourceTrackDragPreview, setSourceTrackDragPreview] =
    useState<SourceTrackDragPreview | null>(null);
  const sourceTrackDragPreviewRef = useRef<SourceTrackDragPreview | null>(null);
  const sourceTrackDragPreviewKeyRef = useRef<string>("");
  const sourceTrackDragPreviewRequestRef = useRef(0);

  // Drops the card and any analysis still running for it.
  const clearSourceTrackDragPreview = useCallback(() => {
    sourceTrackDragPreviewKeyRef.current = "";
    sourceTrackDragPreviewRequestRef.current += 1;
    setSourceTrackDragPreview((current) => {
      releasePreviewThumbnail(current);
      return null;
    });
  }, []);

  const analyzeSourceTrackDragPreview = useCallback(
    async (file: File, dragKey: string, requestId: number) => {
      try {
        const [previewItem] = await getHarness().analyzeMedia(
          { kind: "files", files: [file] },
          PALETTE,
          mediaItems.length,
        );
        if (requestId !== sourceTrackDragPreviewRequestRef.current) {
          revokeObjectUrlIfNeeded(previewItem?.thumbnailUrl);
          return;
        }

        setSourceTrackDragPreview((current) =>
          analyzedSourceTrackDragPreview(current, dragKey, previewItem, bpm),
        );
      } catch (error) {
        if (requestId !== sourceTrackDragPreviewRequestRef.current) {
          return;
        }

        const message = error instanceof Error ? error.message : String(error);
        setSourceTrackDragPreview((current) =>
          current?.dragKey === dragKey
            ? { ...current, status: "error", error: message }
            : current,
        );
      }
    },
    [bpm, mediaItems.length],
  );

  const ensureSourceTrackDragPreview = useCallback(
    (files: File[]) => {
      const dragKey = buildDraggedMediaKey(files);
      const nextLabel = stripFilenameExtension(files[0]?.name ?? "Media clip");

      setSourceTrackDragPreview((current) => {
        if (current?.dragKey === dragKey) {
          return current;
        }

        releasePreviewThumbnail(current);
        return {
          dragKey,
          fileCount: files.length,
          names: files.map((file) => file.name),
          label: nextLabel,
          status: "loading",
        };
      });

      if (sourceTrackDragPreviewKeyRef.current === dragKey) {
        return;
      }

      sourceTrackDragPreviewKeyRef.current = dragKey;
      const requestId = ++sourceTrackDragPreviewRequestRef.current;
      void analyzeSourceTrackDragPreview(files[0], dragKey, requestId);
    },
    [analyzeSourceTrackDragPreview],
  );

  // Media from the Media drawer is already analyzed, so its card is ready at
  // once, with the length its In/Out points give the clip.
  const showMediaDragPreview = useCallback(
    (mediaIds: string[]) => {
      const dragKey = `media:${mediaIds.join("|")}`;
      const items = mediaIds.flatMap(
        (id) => mediaItems.find((item) => item.id === id) ?? [],
      );
      setSourceTrackDragPreview((current) => {
        if (current?.dragKey === dragKey) {
          return current;
        }

        releasePreviewThumbnail(current);
        return mediaSourceTrackDragPreview(dragKey, mediaIds, items, bpm);
      });
    },
    [bpm, mediaItems],
  );

  // Most browsers hide the dragged files until drop, exposing only their
  // count and MIME types, so the preview stays generic until then.
  const showPendingSourceTrackDragPreview = useCallback((fileCount: number) => {
    setSourceTrackDragPreview(
      (current) => current ?? pendingSourceTrackDragPreview(fileCount),
    );
  }, []);

  useEffect(() => {
    sourceTrackDragPreviewRef.current = sourceTrackDragPreview;
  }, [sourceTrackDragPreview]);

  // The In frames the preview of media from the Media drawer shows, decoded
  // for as long as it is dragged.
  const previewItems = sourceTrackDragPreview?.items;
  const sourceTrackDragThumbnailRequests = useMemo(
    () =>
      previewItems
        ? getSourceDropPreviewThumbnailRequests(
            previewItems,
            new Map(mediaItems.map((item) => [item.id, item])),
          )
        : [],
    [mediaItems, previewItems],
  );
  const sourceTrackDragThumbnails = useThumbnailCache(
    sourceTrackDragThumbnailRequests,
  );

  return {
    sourceTrackDragPreview,
    sourceTrackDragPreviewRef,
    sourceTrackDragThumbnails,
    clearSourceTrackDragPreview,
    ensureSourceTrackDragPreview,
    showMediaDragPreview,
    showPendingSourceTrackDragPreview,
  };
}
