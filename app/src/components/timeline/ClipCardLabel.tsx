// What an arrangement clip card's body shows (ClipCard.tsx): its first
// frame, its text or FX badge, and its name over its position and length,
// or its media sync progress.

import { formatDuration } from "../../app/format.ts";
import type { ArrangementClip, TimeSignature } from "../../app/types.ts";
import {
  type ClipMediaState,
  formatClipMediaState,
} from "../../clip-media-state";
import { formatCssColor } from "../../fill-paint.ts";
import {
  formatMediaSyncLabel,
  type MediaSyncView,
} from "../../remote-media-sync.ts";
import { getTextPreview, type TextStyle } from "../../text-style.ts";
import { formatMusicalPosition } from "../../timeline-format.ts";

type ClipCardLabelProps = {
  clip: ArrangementClip;
  signature: TimeSignature;
  /** The first frame, when the card shows one without a filmstrip. */
  thumbnailUrl: string | undefined;
  textStyle: TextStyle | undefined;
  fxLabel: string | undefined;
  mediaState: ClipMediaState;
  mediaSync: MediaSyncView | null;
};

function ClipCardMeta({
  clip,
  signature,
  mediaState,
  mediaSync,
}: Pick<
  ClipCardLabelProps,
  "clip" | "signature" | "mediaState" | "mediaSync"
>) {
  if (mediaSync) {
    return formatMediaSyncLabel(mediaSync);
  }
  return (
    <>
      {formatMusicalPosition(clip.startQ, signature)} /{" "}
      {formatDuration(clip.durationSeconds)}
      {mediaState === "online" ? "" : ` / ${formatClipMediaState(mediaState)}`}
    </>
  );
}

export function ClipCardLabel({
  clip,
  signature,
  thumbnailUrl,
  textStyle,
  fxLabel,
  mediaState,
  mediaSync,
}: ClipCardLabelProps) {
  const textColor =
    textStyle?.paint.kind === "solid"
      ? formatCssColor(textStyle.paint.color)
      : undefined;
  const name = textStyle
    ? getTextPreview(textStyle) || clip.label
    : (fxLabel ?? clip.label);
  return (
    <>
      {thumbnailUrl ? (
        <span
          aria-hidden="true"
          className="clip-card__thumb"
          style={{
            backgroundImage: `url(${thumbnailUrl})`,
          }}
        />
      ) : null}
      {textStyle ? (
        <span
          aria-hidden="true"
          className="clip-card__glyph"
          style={{ color: textColor }}
        >
          T
        </span>
      ) : null}
      {fxLabel ? (
        <span
          aria-hidden="true"
          className="clip-card__glyph clip-card__glyph--fx"
        >
          FX
        </span>
      ) : null}
      <span className="clip-card__text">
        <strong>{name}</strong>
        <span className="clip-card__meta">
          <ClipCardMeta
            clip={clip}
            signature={signature}
            mediaState={mediaState}
            mediaSync={mediaSync}
          />
        </span>
      </span>
    </>
  );
}
