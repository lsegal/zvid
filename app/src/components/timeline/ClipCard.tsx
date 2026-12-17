import { type Dispatch, memo, type SetStateAction } from "react";
import { type Filmstrip, getClipPieceKey } from "../../app/filmstrip.ts";
import type { getShortcutLabels } from "../../app/shortcut-labels.ts";
import { getClipDurationQ } from "../../app/timeline-math.ts";
import type {
  ArrangementClip,
  DragState,
  TimelineSelection,
  TimeSignature,
} from "../../app/types.ts";
import { describeClipMediaState } from "../../clip-media-state";
import { getClipWaveformKind } from "../../clip-waveform.ts";
import { isContextMenuPress } from "../../context-menu.ts";
import type { SessionEffect } from "../../fx-stack";
import { useAudioClipPeaks } from "../../hooks/useAudioClipPeaks.ts";
import type { usePreviewEditing } from "../../hooks/usePreviewEditing.ts";
import type { MediaItem } from "../../media";
import type { useMenus } from "../../menus/useMenus.ts";
import {
  describeMediaSync,
  getMediaSyncClassName,
  type RemoteMediaProgressMap,
} from "../../remote-media-sync.ts";
import type { ThumbnailSnapshot } from "../../thumbnail-cache.ts";
import { getVisibleClipSlice } from "../../waveform-range.ts";
import { MediaSyncSkeleton } from "../MediaSyncSkeleton";
import { ClipCardLabel } from "./ClipCardLabel";
import { ClipPieceMedia } from "./ClipPieceMedia";
import {
  getClipBadges,
  getClipThumbnailUrl,
  getTrimmedEdge,
} from "./clip-card-look.ts";
import { modifierClassNames } from "./modifier-class-names.ts";
import { useClipCardPresses } from "./use-clip-card-presses.ts";
import "./clip-card.css";

// What every clip card in the arrangement shares.
export type ClipCardContext = {
  // Every selected clip, which all show as selected.
  selectedClipIds: ReadonlySet<string>;
  // Every selected source clip, which a move drags along (#1483).
  selectedSourceSpanIds?: ReadonlySet<string>;
  dragState: DragState | null;
  bpm: number;
  quarterPx: number;
  visibleTimelineStartPx: number;
  visibleTimelineWidthPx: number;
  signature: TimeSignature;
  mediaItemsById: ReadonlyMap<string, MediaItem>;
  thumbnails: ThumbnailSnapshot;
  // Each media clip's pieces, one per source clip in its source track
  // window (see source-track-content.ts), and their filmstrips by
  // getClipPieceKey.
  clipPieces: ReadonlyMap<string, ArrangementClip[]>;
  clipFilmstrips: ReadonlyMap<string, Filmstrip>;
  remoteMediaProgress: RemoteMediaProgressMap;
  // The stacks as drawn, with a Ctrl/Cmd-drag duplicate's copied stack.
  timelineEffects: SessionEffect[];
  effects: SessionEffect[];
  prefersReducedMotion: boolean;
  revealedMediaIds: ReadonlySet<string>;
  shortcutLabels: ReturnType<typeof getShortcutLabels>;
  openArrangementClipMenu: ReturnType<
    typeof useMenus
  >["openArrangementClipMenu"];
  startTextEdit: ReturnType<typeof usePreviewEditing>["startTextEdit"];
  setPendingSelection: Dispatch<SetStateAction<TimelineSelection | null>>;
  setDragPreviewClips: Dispatch<SetStateAction<ArrangementClip[] | null>>;
  setSelectedClipId: Dispatch<SetStateAction<string | undefined>>;
  setDragState: Dispatch<SetStateAction<DragState | null>>;
};

type ClipCardProps = {
  clip: ArrangementClip;
  // In a collapsed lane: a plain bar with its name, without frames or
  // waveforms.
  collapsed?: boolean;
} & ClipCardContext;

// An arrangement clip: its body, which selects, moves or Ctrl/Cmd-drags a
// duplicate, the trim handles either side, and its fill, text or FX badge,
// media sync skeleton, and the filmstrip and waveform of each piece of its
// source track window, with nothing over the parts that hold no source
// clip.
export const ClipCard = memo(function ClipCard({
  clip,
  collapsed = false,
  selectedClipIds,
  selectedSourceSpanIds,
  dragState,
  bpm,
  quarterPx,
  visibleTimelineStartPx,
  visibleTimelineWidthPx,
  signature,
  mediaItemsById,
  thumbnails,
  clipPieces,
  clipFilmstrips,
  remoteMediaProgress,
  timelineEffects,
  effects,
  prefersReducedMotion,
  revealedMediaIds,
  shortcutLabels,
  openArrangementClipMenu,
  startTextEdit,
  setPendingSelection,
  setDragPreviewClips,
  setSelectedClipId,
  setDragState,
}: ClipCardProps) {
  const selected = selectedClipIds.has(clip.id);
  // One of several selected clips and source clips, which a drag moves
  // together (#1470, #1483).
  const inGroup =
    selected && selectedClipIds.size + (selectedSourceSpanIds?.size ?? 0) > 1;
  // Keeps the trimmed edge's handle shown while the pointer
  // strays off it mid-drag.
  const trimmedEdge = getTrimmedEdge(dragState, clip.id);
  const trimmingStart = trimmedEdge === "resize-start";
  const trimmingEnd = trimmedEdge === "resize-end";
  const lifted =
    dragState?.kind === "move" &&
    dragState.lifted === true &&
    dragState.clipId === clip.id;
  const durationQ = getClipDurationQ(clip, bpm);
  // The clip's media fields describe its first source clip, which the card
  // reports the state of.
  const media = clip.mediaId ? mediaItemsById.get(clip.mediaId) : undefined;
  const mediaState = describeClipMediaState(clip, media?.availability);
  const pieces = clipPieces.get(clip.id) ?? [];
  const shownPieces = collapsed ? [] : pieces;
  // The first frame it shows, when it starts with one and has no filmstrip.
  const thumbnailUrl = collapsed
    ? undefined
    : getClipThumbnailUrl(clip, pieces[0], {
        bpm,
        mediaItemsById,
        thumbnails,
        clipFilmstrips,
      });
  const filmstrip = pieces.some((_, index) =>
    clipFilmstrips.has(getClipPieceKey(clip.id, index)),
  );
  const mediaSync = media
    ? describeMediaSync(remoteMediaProgress.get(media.id), media.availability)
    : null;
  // Audio-only media draws its waveform, like the Audio lane, until its peaks
  // turn out to be missing. Video with audio overlays it on the frames once
  // its peaks are ready, decoding only while the clip is in view. Each piece
  // draws its own (ClipPieceMedia); the card takes its look from its first
  // source clip's.
  const waveformKind =
    shownPieces.length > 0
      ? getClipWaveformKind(clip, media, mediaState)
      : "none";
  const inView = getVisibleClipSlice(
    clip.startQ * quarterPx,
    durationQ * quarterPx,
    visibleTimelineStartPx,
    visibleTimelineWidthPx,
  );
  const audioPeaks = useAudioClipPeaks(
    media,
    waveformKind === "overlay" && !inView ? "none" : waveformKind,
  );
  const shownWaveform = mediaSync ? "none" : waveformKind;
  const audio = shownWaveform === "audio" && audioPeaks.status !== "none";
  const waveformOverlay =
    shownWaveform === "overlay" && audioPeaks.status === "ready";
  const { fillBackground, textStyle, fxLabel } = getClipBadges(
    clip,
    timelineEffects,
    effects,
  );
  // Frames and fills are content, so their labels keep the dark theme.
  const darkContent = Boolean(filmstrip || fillBackground);
  const { startTrim, pressBody, clickBody } = useClipCardPresses({
    clip,
    durationQ,
    selected,
    inGroup,
    selectedClipIds,
    selectedSourceSpanIds,
    shortcutLabels,
    setPendingSelection,
    setDragPreviewClips,
    setSelectedClipId,
    setDragState,
  });
  const className = modifierClassNames("clip-card", {
    "clip-card--selected": selected,
    "clip-card--trimming": trimmingStart || trimmingEnd,
    "clip-card--lifted": lifted,
    "clip-card--filmstrip": darkContent,
    "clip-card--fill": fillBackground,
    "clip-card--text": textStyle,
    "clip-card--fx": fxLabel,
    "clip-card--audio": audio,
    "clip-card--waveform-overlay": waveformOverlay,
    "is-syncing--animated":
      audio && audioPeaks.status === "loading" && !prefersReducedMotion,
    [mediaSync ? getMediaSyncClassName(mediaSync, prefersReducedMotion) : ""]:
      mediaSync,
    "is-sync-revealed": media && revealedMediaIds.has(media.id),
  });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: right-click is a pointer shortcut; the context-menu key and Shift+F10 open the same menu on the selected clip
    <div
      className={className}
      data-clip-id={clip.id}
      data-theme={darkContent ? "dark" : undefined}
      onContextMenu={(event) => openArrangementClipMenu(event, clip)}
      onPointerDown={(event) => {
        // Right-click, or Ctrl-click on macOS, selects through the
        // menu instead of starting a drag or a lane selection.
        if (isContextMenuPress(event, shortcutLabels.mac)) {
          event.stopPropagation();
        }
      }}
      style={{
        left: clip.startQ * quarterPx,
        width: durationQ * quarterPx,
        ["--clip-accent" as string]: clip.accent,
        ["--clip-tint" as string]: clip.tint,
        // The audio variant's border follows hover in CSS.
        borderColor: audio ? undefined : clip.accent,
        opacity: mediaState === "online" || mediaSync ? 1 : 0.62,
      }}
    >
      {mediaSync ? <MediaSyncSkeleton variant="clip" view={mediaSync} /> : null}
      {fillBackground ? (
        <span
          aria-hidden="true"
          className="clip-card__fill"
          style={{ background: fillBackground }}
        />
      ) : null}
      {shownPieces.map((piece, index) => (
        <ClipPieceMedia
          key={getClipPieceKey(clip.id, index)}
          piece={piece}
          pieceKey={getClipPieceKey(clip.id, index)}
          clipStartQ={clip.startQ}
          bpm={bpm}
          quarterPx={quarterPx}
          visibleTimelineStartPx={visibleTimelineStartPx}
          visibleTimelineWidthPx={visibleTimelineWidthPx}
          mediaItemsById={mediaItemsById}
          thumbnails={thumbnails}
          clipFilmstrips={clipFilmstrips}
          remoteMediaProgress={remoteMediaProgress}
        />
      ))}
      <button
        className={`clip-card__handle clip-card__handle--start${trimmingStart ? " clip-card__handle--trimming" : ""}`}
        onPointerDown={(event) => startTrim(event, "resize-start")}
        type="button"
      />
      <button
        className="clip-card__body"
        onClick={clickBody}
        // Double-clicking a text clip types on it in
        // the preview.
        title={`${shortcutLabels.clipJump} to jump to start, ${shortcutLabels.selectionToggle} to add to or remove from the selection`}
        onDoubleClick={textStyle ? () => startTextEdit(clip.id) : undefined}
        onPointerDown={pressBody}
        type="button"
      >
        <ClipCardLabel
          clip={clip}
          signature={signature}
          thumbnailUrl={filmstrip ? undefined : thumbnailUrl}
          textStyle={textStyle}
          fxLabel={fxLabel}
          mediaState={mediaState}
          mediaSync={mediaSync}
        />
      </button>
      <button
        className={`clip-card__handle clip-card__handle--end${trimmingEnd ? " clip-card__handle--trimming" : ""}`}
        onPointerDown={(event) => startTrim(event, "resize-end")}
        type="button"
      />
    </div>
  );
});
