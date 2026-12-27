// What the FX panel shows for the current selection: the layer and clip
// whose stacks it edits, and the layers an Order device lists.
import { describeMediaAvailability } from "../clip-media-state.ts";
import { type FxLayerOption, getFxClipName } from "../fx-chain.ts";
import { FX_CLIP_LABEL, isFxClip } from "../fx-clip.ts";
import { getEffectDefinition, isMidiEffectName } from "../fx-registry.ts";
import {
  clipEffectTrackId,
  isLayerFxEnabled,
  type SessionEffect,
  sourceClipEffectTrackId,
  sourceTrackEffectTrackId,
} from "../fx-stack.ts";
import type { MediaItem } from "../media.ts";
import { getClipSourcePieces } from "../source-track-content.ts";
import { isTextClip, TEXT_CLIP_KIND } from "../text-clip.ts";
import { getTextPreview, resolveTextStyle } from "../text-style.ts";
import type { SourceSelection } from "./source-selection.ts";
import { isClipAtPlayhead } from "./timeline-math.ts";
import type {
  ArrangementClip,
  Lane,
  SourceSpan,
  SourceTrack,
} from "./types.ts";
import { getSwatch } from "./util.ts";

// Audio clips have no visual effects; that only applies while one is
// selected, not to the layer on its own. A text clip is "text", the only
// kind whose stack takes a Text device.
export function getFxKind(
  selectedClip: ArrangementClip | undefined,
  mediaItemsById: ReadonlyMap<string, MediaItem>,
) {
  if (isTextClip(selectedClip)) {
    return TEXT_CLIP_KIND;
  }
  return selectedClip?.mediaId
    ? mediaItemsById.get(selectedClip.mediaId)?.kind
    : undefined;
}

// Layers the compositor arranges at the playhead: one per layer with a
// fill, text, image (Lottie included) or online video clip there, among the
// clips it renders (see resolveRenderClips), which leave out media clips
// over no source clip and those on hidden source tracks. Clips on hidden
// layers take no Order slot, and FX clips draw nothing, so neither counts.
// The Order device warns when a grid hides some.
export function getPlayheadVisualLaneIds(
  renderClips: readonly (ArrangementClip & { hidden?: boolean })[],
  mediaItemsById: ReadonlyMap<string, MediaItem>,
  playheadQ: number,
  bpm: number,
) {
  return new Set(
    renderClips
      .filter(
        (clip) =>
          !clip.hidden &&
          isClipAtPlayhead(clip, playheadQ, bpm) &&
          isVisualClip(clip, mediaItemsById),
      )
      .map((clip) => clip.laneId),
  );
}

function isVisualClip(
  clip: ArrangementClip,
  mediaItemsById: ReadonlyMap<string, MediaItem>,
) {
  if (clip.kind === "fill" || clip.kind === "text") {
    return true;
  }
  if (clip.kind === "fx") {
    return false;
  }
  const media = clip.mediaId ? mediaItemsById.get(clip.mediaId) : undefined;
  return (
    (media?.kind === "video" || media?.kind === "image") &&
    describeMediaAvailability(media.availability) === "online"
  );
}

// The selected FX clip's layer rank, when an FX clip is selected.
export function getSelectedFxClipRank(
  selectedClip: ArrangementClip | undefined,
  lanePriority: ReadonlyMap<string, number>,
) {
  return isFxClip(selectedClip)
    ? lanePriority.get(selectedClip?.laneId ?? "")
    : undefined;
}

// Whether a layer lies beneath the selected FX clip, so an Order on it
// arranges that layer.
export function isBeneathFxClipRank(
  lanePriority: ReadonlyMap<string, number>,
  selectedFxClipRank: number | undefined,
  laneId: string,
) {
  return (
    selectedFxClipRank !== undefined &&
    (lanePriority.get(laneId) ?? -1) > selectedFxClipRank
  );
}

// The layers an Order's Layers menu lists, in timeline order.
export function buildOrderLayerOptions(
  lanes: readonly Lane[],
): FxLayerOption[] {
  return lanes.map((lane, index) => ({
    id: lane.id,
    number: index + 1,
    name: lane.name,
    color: lane.colorIndex >= 0 ? getSwatch(lane.colorIndex).accent : undefined,
  }));
}

// The clip whose own stack the FX chain shows: only an explicitly
// selected clip, on the layer the chain shows.
export function getFxClip(
  selectedClip: ArrangementClip | undefined,
  fxLaneId: string | undefined,
  effects: readonly SessionEffect[],
) {
  return selectedClip && selectedClip.laneId === fxLaneId
    ? {
        id: selectedClip.id,
        name: getFxClipName(
          selectedClip.label,
          isTextClip(selectedClip)
            ? getTextPreview(
                resolveTextStyle(
                  effects,
                  selectedClip.laneId,
                  clipEffectTrackId(selectedClip.id),
                ),
              )
            : isFxClip(selectedClip)
              ? FX_CLIP_LABEL
              : undefined,
        ),
      }
    : undefined;
}

// An FX clip's own stack offers only effects that work on a composite.
export function getFxClipScope(
  selectedClip: ArrangementClip | undefined,
): "fxClip" | "clip" {
  return isFxClip(selectedClip) ? "fxClip" : "clip";
}

// The stacks the FX chain shows for a source selection, in place of a
// layer's and a layer clip's: the source track's own stack, and the
// selected source clip's, which its FX switch bypasses like a layer's.
// Undefined when no source track or clip is selected.
export function getSourceFxStacks(
  selection: SourceSelection | undefined,
  sourceTracks: readonly Pick<SourceTrack, "id" | "name" | "fxEnabled">[],
  sourceSpans: readonly Pick<
    SourceSpan,
    "id" | "label" | "mediaId" | "notes" | "sourceTrackId"
  >[],
) {
  if (!selection) {
    return undefined;
  }

  const track = sourceTracks.find(
    (candidate) => candidate.id === selection.sourceTrackId,
  );
  const span =
    selection.sourceSpanId === undefined
      ? undefined
      : sourceSpans.find(
          (candidate) => candidate.id === selection.sourceSpanId,
        );
  return {
    trackId: track?.id,
    trackStackId: track ? sourceTrackEffectTrackId(track.id) : undefined,
    trackName: track?.name,
    trackFxEnabled: isLayerFxEnabled(track),
    clipStackId: span ? sourceClipEffectTrackId(span.id) : undefined,
    clipName: span ? getFxClipName(span.label) : undefined,
    mediaId: span?.mediaId,
    midi: span?.notes !== undefined,
    // A track with no media clips, shown on its own, also offers MIDI effects.
    midiTrack:
      span === undefined &&
      !sourceSpans.some(
        (candidate) =>
          candidate.sourceTrackId === track?.id && !candidate.notes,
      ),
  };
}

// One source stack a layer clip inherits, as the FX panel lists it.
export type InheritedSourceStack = {
  stackId: string;
  kind: "track" | "clip";
  name: string;
  effects: { id: string; name: string; enabled: boolean }[];
};

// The source stacks the selected media layer clip inherits, ahead of its
// own (see composition-source-effects.ts): its source track's, then those
// of the source clips its window shows, in time order. Their MIDI effects
// make the source clip's sound rather than process it, so they are left
// out. Undefined when nothing is inherited, or the source track's FX
// switch bypasses it all.
export function getInheritedSourceStacks(
  selectedClip: ArrangementClip | undefined,
  sourceTracks: readonly Pick<SourceTrack, "id" | "name" | "fxEnabled">[],
  sourceSpans: readonly SourceSpan[],
  effects: readonly SessionEffect[],
  bpm: number,
): InheritedSourceStack[] | undefined {
  if (!selectedClip || selectedClip.kind) {
    return undefined;
  }
  const track = sourceTracks.find(
    (candidate) => candidate.id === selectedClip.sourceTrackId,
  );
  if (track && !isLayerFxEnabled(track)) {
    return undefined;
  }
  const spans = getClipSourcePieces(selectedClip, sourceSpans, bpm)
    .map((piece) => piece.span)
    .filter((span, index, all) => all.indexOf(span) === index);
  const stackOf = (
    stackId: string,
    kind: InheritedSourceStack["kind"],
    name: string,
  ): InheritedSourceStack => ({
    stackId,
    kind,
    name,
    effects: effects
      .filter(
        (effect) =>
          effect.trackId === stackId && !isMidiEffectName(effect.effectName),
      )
      .map((effect) => ({
        id: effect.id,
        name: getEffectDefinition(effect.effectName).displayName,
        enabled: effect.enabled !== false,
      })),
  });
  const stacks = [
    stackOf(
      sourceTrackEffectTrackId(selectedClip.sourceTrackId),
      "track",
      track?.name ?? "Source track",
    ),
    ...spans.map((span) =>
      stackOf(
        sourceClipEffectTrackId(span.id),
        "clip",
        getFxClipName(span.label),
      ),
    ),
  ].filter((stack) => stack.effects.length > 0);
  return stacks.length ? stacks : undefined;
}
