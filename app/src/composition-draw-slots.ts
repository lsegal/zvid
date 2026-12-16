// Which active clips take a slot in the composite (see drawComposition).
import type { CompositeLayer } from "./composition-draw.ts";
import { imageFrameOf } from "./composition-textures.ts";

// An FX clip takes a slot when it has a chain to apply, or when it is in
// bounds and its Order or transition arranges the layers beneath it.
function fxTakesSlot(
  entry: CompositeLayer,
  fxSteps: ReadonlyMap<CompositeLayer, unknown>,
): boolean {
  if (fxSteps.has(entry)) {
    return true;
  }
  return (
    entry.isInBounds &&
    (entry.order !== undefined || entry.transition !== undefined)
  );
}

// Whether a picture clip has something to draw: a fill, text, a video
// element or an image frame.
function hasPicture(
  entry: CompositeLayer,
  mediaRefs: Map<string, HTMLMediaElement>,
): boolean {
  if (entry.fill || entry.text) {
    return true;
  }
  return (
    mediaRefs.get(entry.sourceKey) instanceof HTMLVideoElement ||
    Boolean(imageFrameOf(entry))
  );
}

// FX clips and the layers the Order excludes take no slot; picture clips
// take one when they are in bounds and have something to draw.
export function takesCompositeSlot(
  entry: CompositeLayer,
  fxSteps: ReadonlyMap<CompositeLayer, unknown>,
  mediaRefs: Map<string, HTMLMediaElement>,
): boolean {
  if (entry.fx) {
    return fxTakesSlot(entry, fxSteps);
  }
  return entry.isInBounds && hasPicture(entry, mediaRefs);
}
