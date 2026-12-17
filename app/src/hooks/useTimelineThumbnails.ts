import { useMemo } from "react";
import { getClipPieceKey } from "../app/filmstrip.ts";
import type { ArrangementClip, SourceSpan } from "../app/types.ts";
import { logClient } from "../app/util.ts";
import type { MediaItem } from "../media";
import { isRowCollapsed, type RowHeights } from "../row-heights.ts";
import { getClipPieceClips } from "../source-track-content.ts";
import { useThumbnailCache } from "../use-thumbnail-cache";
import {
  type FilmstripView,
  getClipFilmstrips,
  getSpanFilmstrips,
  getThumbnailRequests,
} from "./useTimelineThumbnails-requests.ts";

export type TimelineThumbnailsInputs = {
  bpm: number;
  quarterPx: number;
  timelineClips: ArrangementClip[];
  sourceSpans: SourceSpan[];
  mediaItemsById: ReadonlyMap<string, MediaItem>;
  filmstripRangeStartPx: number;
  filmstripRangeEndPx: number;
  // Collapsed rows draw no frames, so theirs are not requested.
  rowHeights: RowHeights;
};

// The filmstrips and thumbnails the timeline's clips and source spans show.
// A media clip shows its source track window piece by piece (see
// source-track-content.ts), so its pieces get theirs, by getClipPieceKey.
export function useTimelineThumbnails({
  bpm,
  quarterPx,
  timelineClips,
  sourceSpans,
  mediaItemsById,
  filmstripRangeStartPx,
  filmstripRangeEndPx,
  rowHeights,
}: TimelineThumbnailsInputs) {
  const pixelRatio = window.devicePixelRatio || 1;
  // Each media clip's pieces, as its source clips stand now, a dragged one
  // included.
  const clipPieces = useMemo(
    () =>
      new Map(
        timelineClips.flatMap((clip) =>
          clip.kind
            ? []
            : [[clip.id, getClipPieceClips(clip, sourceSpans, bpm)] as const],
        ),
      ),
    [bpm, sourceSpans, timelineClips],
  );
  // Every clip piece outside a collapsed layer, by its key.
  const pieces = useMemo(() => {
    const collapsedClipIds = new Set(
      timelineClips
        .filter((clip) => isRowCollapsed(rowHeights, "lane", clip.laneId))
        .map((clip) => clip.id),
    );
    return [...clipPieces].flatMap(([clipId, clipPieceClips]) =>
      collapsedClipIds.has(clipId)
        ? []
        : clipPieceClips.map(
            (clip, index) => [getClipPieceKey(clipId, index), clip] as const,
          ),
    );
  }, [clipPieces, rowHeights, timelineClips]);
  // The source spans outside a collapsed source track.
  const shownSourceSpans = useMemo(
    () =>
      sourceSpans.filter(
        (span) => !isRowCollapsed(rowHeights, "source", span.sourceTrackId),
      ),
    [rowHeights, sourceSpans],
  );
  // The filmstrip tiles of each online video clip piece and source span near
  // the visible range.
  const view = useMemo<FilmstripView>(
    () => ({
      bpm,
      quarterPx,
      pixelRatio,
      range: { startPx: filmstripRangeStartPx, endPx: filmstripRangeEndPx },
    }),
    [bpm, filmstripRangeEndPx, filmstripRangeStartPx, pixelRatio, quarterPx],
  );
  const clipFilmstrips = useMemo(
    () => getClipFilmstrips(pieces, mediaItemsById, view),
    [mediaItemsById, pieces, view],
  );
  const spanFilmstrips = useMemo(
    () => getSpanFilmstrips(shownSourceSpans, mediaItemsById, view),
    [mediaItemsById, shownSourceSpans, view],
  );
  const thumbnailRequests = useMemo(
    () =>
      getThumbnailRequests({
        bpm,
        pieces,
        shownSourceSpans,
        mediaItemsById,
        clipFilmstrips,
        spanFilmstrips,
      }),
    [
      bpm,
      clipFilmstrips,
      mediaItemsById,
      pieces,
      shownSourceSpans,
      spanFilmstrips,
    ],
  );
  const thumbnails = useThumbnailCache(thumbnailRequests, (request, error) => {
    logClient("thumbnail:error", {
      owner: request.owner,
      mediaId: request.media.id,
      message: error instanceof Error ? error.message : String(error),
    });
  });

  return { clipPieces, clipFilmstrips, spanFilmstrips, thumbnails };
}
