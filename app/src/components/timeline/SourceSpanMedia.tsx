// What fills a source span (SourceSpan.tsx): its media sync skeleton, MIDI
// notes, waveform, filmstrip or still frame, and the status line under its
// name.

import { type Filmstrip, getFilmstripTileOwner } from "../../app/filmstrip.ts";
import { secondsToQuarters } from "../../app/timeline-math.ts";
import type { SourceSpan as SourceSpanClip } from "../../app/types.ts";
import { pluralize } from "../../app/util.ts";
import {
  type ClipMediaState,
  formatClipMediaState,
} from "../../clip-media-state";
import type { AudioClipPeaks } from "../../hooks/useAudioClipPeaks.ts";
import {
  formatMediaSyncLabel,
  type MediaSyncView,
} from "../../remote-media-sync.ts";
import {
  getThumbnailCacheKey,
  type ThumbnailSnapshot,
} from "../../thumbnail-cache.ts";
import type { WaveformSourceRange } from "../../waveform-range.ts";
import { MediaSyncSkeleton } from "../MediaSyncSkeleton";
import { ClipWaveform } from "./ClipWaveform";
import { MidiClipThumbnail } from "./MidiClipThumbnail";

/** Where a span sits on the timeline, and the part of its media it plays. */
export type SpanPlacement = {
  clipLeftPx: number;
  clipWidthPx: number;
  visibleStartPx: number;
  visibleWidthPx: number;
  range: WaveformSourceRange;
};

// A CSS `url()` of `url`, if there is one.
function cssUrl(url: string | null | undefined) {
  return url ? `url(${url})` : undefined;
}

// The span's still thumbnail, covering it, if it has one.
function StillThumb({ url }: { url: string | null | undefined }) {
  const style = url
    ? {
        backgroundImage: `url(${url})`,
        backgroundSize: "cover",
        backgroundPosition: "center",
      }
    : undefined;
  return <div className="source-span__thumb" style={style} />;
}

function SpanFilmstrip({
  spanId,
  filmstrip,
  thumbnails,
  thumbnailUrl,
}: {
  spanId: string;
  filmstrip: Filmstrip;
  thumbnails: ThumbnailSnapshot;
  thumbnailUrl: string | undefined;
}) {
  return (
    <span aria-hidden="true" className="source-span__filmstrip">
      {filmstrip.tiles.map((tile) => {
        // A tile shows the span's start
        // frame until its own frame is
        // decoded.
        const tileUrl =
          thumbnails.get(
            getThumbnailCacheKey(
              filmstrip.media.id,
              tile.timeSeconds,
              filmstrip.size,
            ),
            getFilmstripTileOwner("span", spanId, tile.index),
          ) ?? thumbnailUrl;
        return (
          <span
            key={tile.index}
            className="source-span__tile"
            style={{
              left: tile.leftPx,
              width: tile.widthPx,
              backgroundImage: cssUrl(tileUrl),
            }}
          />
        );
      })}
    </span>
  );
}

type SourceSpanMediaProps = {
  clip: SourceSpanClip;
  collapsed: boolean;
  bpm: number;
  lengthQ: number;
  placement: SpanPlacement;
  thumbnails: ThumbnailSnapshot;
  thumbnailUrl: string | undefined;
  filmstrip: Filmstrip | undefined;
  mediaSync: MediaSyncView | null;
  /** The span's audio-only waveform, when it draws one. */
  audioPeaks: AudioClipPeaks | undefined;
};

export function SourceSpanMedia({
  clip,
  collapsed,
  bpm,
  lengthQ,
  placement,
  thumbnails,
  thumbnailUrl,
  filmstrip,
  mediaSync,
  audioPeaks,
}: SourceSpanMediaProps) {
  if (mediaSync) {
    return <MediaSyncSkeleton variant="span" view={mediaSync} />;
  }
  if (clip.notes) {
    return collapsed ? null : (
      <MidiClipThumbnail
        lengthQ={lengthQ}
        notes={clip.notes}
        timeline={clip.midiTimeline}
        trimStartQ={secondsToQuarters(clip.trimStartSeconds, bpm)}
      />
    );
  }
  if (audioPeaks) {
    return (
      <ClipWaveform
        className="source-span__waveform"
        peaks={audioPeaks}
        {...placement}
      />
    );
  }
  if (filmstrip) {
    return (
      <SpanFilmstrip
        spanId={clip.id}
        filmstrip={filmstrip}
        thumbnails={thumbnails}
        thumbnailUrl={thumbnailUrl}
      />
    );
  }
  // The span's still frame, shown when nothing else fills it.
  return collapsed ? null : <StillThumb url={thumbnailUrl} />;
}

/** The line under a span's name: its sync, notes, or media state. */
export function sourceSpanStatus(
  clip: SourceSpanClip,
  mediaSync: MediaSyncView | null,
  mediaState: ClipMediaState,
) {
  if (mediaSync) {
    return formatMediaSyncLabel(mediaSync);
  }
  return clip.notes
    ? `MIDI · ${pluralize(clip.notes.length, "note")}`
    : formatClipMediaState(mediaState);
}
