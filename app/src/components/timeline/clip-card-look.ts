// How an arrangement clip card (ClipCard.tsx) looks: the first frame it
// shows, its fill, text or FX badge, and its class names.

import { type Filmstrip, getClipPieceKey } from "../../app/filmstrip.ts";
import type { ArrangementClip, DragState } from "../../app/types.ts";
import { describeClipMediaState } from "../../clip-media-state";
import { isFillClip } from "../../fill-clip.ts";
import { formatFillPaintCss, resolveFillPaint } from "../../fill-paint.ts";
import { describeFxClip, isFxClip } from "../../fx-clip.ts";
import { clipEffectTrackId, type SessionEffect } from "../../fx-stack";
import { type MediaItem, showsPicture } from "../../media";
import { isTextClip } from "../../text-clip.ts";
import { resolveTextStyle } from "../../text-style.ts";
import {
  getClipThumbnailTimeSeconds,
  getThumbnailCacheKey,
  type ThumbnailSnapshot,
} from "../../thumbnail-cache.ts";

// The first piece of a clip, and its media, when the card shows that piece's
// first frame: the piece starts where the clip does and shows an online
// picture.
function getFirstFrame(
  clip: ArrangementClip,
  piece: ArrangementClip | undefined,
  mediaItemsById: ReadonlyMap<string, MediaItem>,
) {
  const media =
    piece?.mediaId && piece.startQ === clip.startQ
      ? mediaItemsById.get(piece.mediaId)
      : undefined;
  const online =
    piece !== undefined &&
    media !== undefined &&
    showsPicture(media) &&
    describeClipMediaState(piece, media.availability) === "online";
  return online ? { piece, media } : undefined;
}

type ThumbnailSources = {
  bpm: number;
  mediaItemsById: ReadonlyMap<string, MediaItem>;
  thumbnails: ThumbnailSnapshot;
  clipFilmstrips: ReadonlyMap<string, Filmstrip>;
};

// The first frame the card shows, when it starts with one.
export function getClipThumbnailUrl(
  clip: ArrangementClip,
  firstPiece: ArrangementClip | undefined,
  { bpm, mediaItemsById, thumbnails, clipFilmstrips }: ThumbnailSources,
) {
  const firstFrame = getFirstFrame(clip, firstPiece, mediaItemsById);
  if (!firstFrame) {
    return undefined;
  }
  const pieceKey = getClipPieceKey(clip.id, 0);
  return (
    thumbnails.get(
      getThumbnailCacheKey(
        firstFrame.media.id,
        getClipThumbnailTimeSeconds(
          firstFrame.piece,
          firstFrame.media.durationSeconds,
          bpm,
        ),
        clipFilmstrips.get(pieceKey)?.size,
      ),
      `clip:${pieceKey}`,
    ) ?? firstFrame.media.thumbnailUrl
  );
}

// The clip's fill, text style and FX name, as the compositor draws it: the
// clip's own Color or Text first, else its layer's.
export function getClipBadges(
  clip: ArrangementClip,
  timelineEffects: SessionEffect[],
  effects: SessionEffect[],
) {
  const trackId = clipEffectTrackId(clip.id);
  return {
    fillBackground: isFillClip(clip)
      ? formatFillPaintCss(
          resolveFillPaint(timelineEffects, clip.laneId, trackId),
        )
      : undefined,
    textStyle: isTextClip(clip)
      ? resolveTextStyle(timelineEffects, clip.laneId, trackId)
      : undefined,
    fxLabel: isFxClip(clip) ? describeFxClip(effects, clip.id) : undefined,
  };
}

/** The class names of a clip card, from the modifiers that apply. */
export function clipCardClassName(modifiers: Record<string, unknown>) {
  return [
    "clip-card",
    ...Object.entries(modifiers)
      .filter(([, applies]) => applies)
      .map(([name]) => name),
  ].join(" ");
}

// The edge of the clip a drag is trimming, if any.
export function getTrimmedEdge(dragState: DragState | null, clipId: string) {
  if (dragState?.kind !== "resize-start" && dragState?.kind !== "resize-end") {
    return undefined;
  }
  return dragState.clipId === clipId ? dragState.kind : undefined;
}
