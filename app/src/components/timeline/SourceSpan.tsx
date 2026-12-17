import { type Dispatch, memo, type SetStateAction } from "react";
import type { Filmstrip } from "../../app/filmstrip.ts";
import type { getShortcutLabels } from "../../app/shortcut-labels.ts";
import { getClipDurationQ } from "../../app/timeline-math.ts";
import type {
  ClipMenuState,
  SourceSpan as SourceSpanClip,
  SourceSpanDragState,
} from "../../app/types.ts";
import { describeClipMediaState } from "../../clip-media-state";
import { getClipWaveformKind } from "../../clip-waveform.ts";
import { useAudioClipPeaks } from "../../hooks/useAudioClipPeaks.ts";
import { type MediaItem, showsPicture } from "../../media";
import type { useMenus } from "../../menus/useMenus.ts";
import {
  describeMediaSync,
  getMediaSyncClassName,
  type RemoteMediaProgressMap,
} from "../../remote-media-sync.ts";
import {
  getThumbnailCacheKey,
  type ThumbnailSnapshot,
} from "../../thumbnail-cache.ts";
import {
  getSourceSpanWaveformRange,
  getVisibleClipSlice,
} from "../../waveform-range.ts";
import { ClipWaveform } from "./ClipWaveform";
import { MediaLoopMarkers } from "./MediaLoopMarkers";
import { modifierClassNames } from "./modifier-class-names.ts";
import { SourceSpanMedia, sourceSpanStatus } from "./SourceSpanMedia";
import "./source-span.css";
import { useSourceSpanPresses } from "./use-source-span-presses.ts";

// What every source span shares.
export type SourceSpanContext = {
  bpm: number;
  quarterPx: number;
  visibleTimelineStartPx: number;
  visibleTimelineWidthPx: number;
  mediaItemsById: ReadonlyMap<string, MediaItem>;
  thumbnails: ThumbnailSnapshot;
  spanFilmstrips: ReadonlyMap<string, Filmstrip>;
  remoteMediaProgress: RemoteMediaProgressMap;
  prefersReducedMotion: boolean;
  revealedMediaIds: ReadonlySet<string>;
  clipMenu: ClipMenuState | null;
  // Every selected source clip, which all show as selected.
  selectedSourceSpanIds: ReadonlySet<string>;
  // Selects the span alone, adds or removes it with "toggle" (Shift-click),
  // or with "menu" keeps a multi-selection it is in.
  selectSourceSpan: (
    sourceSpan: SourceSpanClip,
    mode?: "select" | "toggle" | "menu",
  ) => void;
  shortcutLabels: ReturnType<typeof getShortcutLabels>;
  addSourceSpanToArrangement: (sourceSpan: SourceSpanClip) => void;
  openSourceSpanMenu: ReturnType<typeof useMenus>["openSourceSpanMenu"];
  sourceSpanDrag: SourceSpanDragState | null;
  setSourceSpanDrag: Dispatch<SetStateAction<SourceSpanDragState | null>>;
  // Locked source tracks' spans can't be moved or trimmed.
  locked: boolean;
};

type SourceSpanProps = {
  clip: SourceSpanClip;
  // In a collapsed source track: a plain bar with its name, without frames
  // or waveforms.
  collapsed?: boolean;
} & SourceSpanContext;

// A span of a source track's media: its filmstrip, thumbnail or waveform and
// name. A click selects it, dragging it moves it in its track and dragging an
// edge trims it, like an arrangement clip, unless the source tracks are
// locked; Ctrl/Cmd-dragging it drags a copy, Ctrl/Cmd-click adds it to the
// arrangement, and a right-click selects it and opens its menu.
export const SourceSpan = memo(function SourceSpan({
  clip,
  collapsed = false,
  bpm,
  quarterPx,
  visibleTimelineStartPx,
  visibleTimelineWidthPx,
  mediaItemsById,
  thumbnails,
  spanFilmstrips,
  remoteMediaProgress,
  prefersReducedMotion,
  revealedMediaIds,
  clipMenu,
  selectedSourceSpanIds,
  selectSourceSpan,
  shortcutLabels,
  addSourceSpanToArrangement,
  openSourceSpanMenu,
  sourceSpanDrag,
  setSourceSpanDrag,
  locked,
}: SourceSpanProps) {
  const media = clip.mediaId ? mediaItemsById.get(clip.mediaId) : undefined;
  // A MIDI clip's notes are its content, so it reads as online, not as a
  // placeholder without media.
  const midiNotes = clip.notes;
  const mediaState = midiNotes
    ? "online"
    : describeClipMediaState(clip, media?.availability);
  const shownMedia = collapsed ? undefined : media;
  const thumbnailUrl = shownMedia
    ? (thumbnails.get(
        getThumbnailCacheKey(
          shownMedia.id,
          clip.trimStartSeconds,
          spanFilmstrips.get(clip.id)?.size,
        ),
        `span:${clip.id}`,
      ) ?? shownMedia.thumbnailUrl)
    : undefined;
  const filmstrip =
    shownMedia && showsPicture(shownMedia) && mediaState === "online"
      ? spanFilmstrips.get(clip.id)
      : undefined;
  const mediaSync = media
    ? describeMediaSync(remoteMediaProgress.get(media.id), media.availability)
    : null;
  const lengthQ = getClipDurationQ(clip, bpm);
  const widthPx = lengthQ * quarterPx;
  const placement = {
    clipLeftPx: clip.startQ * quarterPx,
    clipWidthPx: widthPx,
    range: getSourceSpanWaveformRange(
      clip,
      bpm,
      quarterPx,
      media?.durationSeconds ?? 0,
    ),
    visibleStartPx: visibleTimelineStartPx,
    visibleWidthPx: visibleTimelineWidthPx,
  };
  // Audio-only media draws its waveform, like the Audio lane, until its peaks
  // turn out to be missing. Video with audio overlays it on the frames once
  // its peaks are ready, decoding only while the span is in view.
  const waveformKind = collapsed
    ? "none"
    : getClipWaveformKind(clip, media, mediaState);
  const inView = getVisibleClipSlice(
    placement.clipLeftPx,
    widthPx,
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
  // Keeps the trimmed edge's handle shown while the pointer strays off it
  // mid-drag.
  const dragKind =
    sourceSpanDrag?.spanId === clip.id ? sourceSpanDrag.kind : undefined;
  const trimmingStart = dragKind === "resize-start";
  const trimmingEnd = dragKind === "resize-end";
  const { startDrag, notePress, click } = useSourceSpanPresses({
    clip,
    locked,
    shortcutLabels,
    selectedSourceSpanIds,
    selectSourceSpan,
    addSourceSpanToArrangement,
    setSourceSpanDrag,
  });

  const selected =
    selectedSourceSpanIds.has(clip.id) ||
    (clipMenu?.kind === "span" && clipMenu.spanId === clip.id);
  const className = modifierClassNames("source-span", {
    "source-span--locked": locked,
    "source-span--trimming": trimmingStart || trimmingEnd,
    "source-span--moving": dragKind === "move",
    "source-span--filmstrip": filmstrip,
    "source-span--audio": audio,
    "source-span--waveform-overlay": waveformOverlay,
    "is-syncing--animated":
      audio && audioPeaks.status === "loading" && !prefersReducedMotion,
    [mediaSync ? getMediaSyncClassName(mediaSync, prefersReducedMotion) : ""]:
      mediaSync,
    "is-sync-revealed": media && revealedMediaIds.has(media.id),
    "source-span--selected": selected,
    "source-span--collapsed": collapsed,
    "source-span--midi": midiNotes,
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking, dragging, Ctrl/Cmd-click and right-click are pointer gestures; pressing a source layer's number key commits a selection from the keyboard
    // biome-ignore lint/a11y/useKeyWithClickEvents: selecting with a click is a mouse shortcut; the source track's name button selects its track from the keyboard
    <div
      className={className}
      data-source-span-id={clip.id}
      // Frames are content, so their labels keep the dark theme.
      data-theme={filmstrip ? "dark" : undefined}
      onClick={click}
      onContextMenu={(event) => {
        selectSourceSpan(clip, "menu");
        openSourceSpanMenu(event, clip);
      }}
      onPointerDownCapture={notePress}
      onPointerDown={(event) => startDrag(event, "move")}
      title={`${shortcutLabels.sourceClipDrop} to add this clip to the arrangement, ${shortcutLabels.selectionToggle} to add it to or remove it from the selection`}
      style={{
        left: placement.clipLeftPx,
        width: widthPx,
        ["--clip-accent" as string]: clip.accent,
        ["--clip-tint" as string]: clip.tint,
        // The audio variant's border follows hover in CSS.
        borderColor: audio ? undefined : clip.accent,
        opacity: mediaState === "online" || mediaSync ? 1 : 0.56,
      }}
    >
      <SourceSpanMedia
        clip={clip}
        collapsed={collapsed}
        bpm={bpm}
        lengthQ={lengthQ}
        placement={placement}
        thumbnails={thumbnails}
        thumbnailUrl={thumbnailUrl}
        filmstrip={filmstrip}
        mediaSync={mediaSync}
        audioPeaks={audio ? audioPeaks : undefined}
      />
      {waveformOverlay ? (
        <ClipWaveform
          className="source-span__waveform-overlay"
          peaks={audioPeaks}
          {...placement}
        />
      ) : null}
      {!collapsed && !mediaSync && !midiNotes && mediaState === "online" ? (
        <MediaLoopMarkers {...placement} />
      ) : null}
      <div className="source-span__body">
        <span>{clip.label}</span>
        <small>{sourceSpanStatus(clip, mediaSync, mediaState)}</small>
        <div
          className="source-span__line"
          style={{ backgroundColor: clip.accent }}
        />
      </div>
      {locked ? null : (
        <>
          <button
            aria-label={`Trim the start of ${clip.label}`}
            className={`source-span__handle source-span__handle--start${trimmingStart ? " source-span__handle--trimming" : ""}`}
            onPointerDown={(event) => startDrag(event, "resize-start")}
            tabIndex={-1}
            type="button"
          />
          <button
            aria-label={`Trim the end of ${clip.label}`}
            className={`source-span__handle source-span__handle--end${trimmingEnd ? " source-span__handle--trimming" : ""}`}
            onPointerDown={(event) => startDrag(event, "resize-end")}
            tabIndex={-1}
            type="button"
          />
        </>
      )}
    </div>
  );
});
