import {
  FILL_RASTER,
  type RasterExtent,
  type RasterKind,
  type RasterSize,
  TEXT_RASTER,
} from "./composition-raster-cache.ts";
import {
  getOrCreateTexture,
  type SourceTextures,
} from "./composition-texture-store.ts";
import { type FillPaint, rasterizeFillPaint } from "./fill-paint.ts";
import { renderStats } from "./render-stats.ts";
import { isFontFaceReady, resolveFontFace } from "./text-fonts.ts";
import { createTextCanvas, drawText } from "./text-render.ts";
import type { TextStyle } from "./text-style.ts";

export {
  imageFrameOf,
  type MediaSource,
  uploadMediaTexture,
  uploadVideoTexture,
} from "./composition-media-textures.ts";
export {
  beginTextureDraw,
  createSourceTextures,
  releaseAllTextures,
  releaseTexture,
  type SourceTextures,
  TEXTURE_GRACE_DRAWS,
} from "./composition-texture-store.ts";

// Fill textures are drawn at most this many pixels on a side; the linear
// filter smooths gradients when the band is larger.
const MAX_FILL_TEXTURE_SIZE = 512;

// Gradient fills drawn recently, by paint and size, so many clips filled
// alike, such as a grid of dots, draw their gradient once.
const FILL_RASTERS_KEPT = 16;

// The texture `content` is drawn into at `size`: a raster the source
// already drew, or a new one `draw` uploads into the bound texture. Returns
// undefined when nothing is drawn yet; `settled` is false when a nearby
// raster stands in for an animating source, which a later frame draws
// exactly.
function generatedTexture<T>(
  textures: SourceTextures,
  sourceKey: string,
  kind: RasterKind<T>,
  content: T,
  size: RasterSize,
  extent: RasterExtent,
  preview: boolean,
  draw: ((textureId: string) => boolean) | undefined,
) {
  const { gl } = textures;
  const found = textures.rasters.lookup(
    sourceKey,
    kind,
    content,
    size,
    extent,
    preview,
  );
  if (found.raster) {
    const texture = getOrCreateTexture(textures, found.raster.textureId);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    return { texture, settled: found.exact };
  }
  if (!draw) {
    // It can't be drawn yet: keep showing what it last drew. It is redrawn
    // when it can be, such as when its font loads.
    const latest = textures.rasters.latest(sourceKey);
    return (
      latest && {
        texture: getOrCreateTexture(textures, latest.textureId),
        settled: true,
      }
    );
  }
  const { textureId } = found;
  const texture = getOrCreateTexture(textures, textureId);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  if (!draw(textureId)) {
    return undefined;
  }
  textures.rasters.store(sourceKey, textureId, content, size);
  return { texture, settled: true };
}

// Draws a fill's colors into its texture, top row first like an uploaded
// video frame, when they or the band size changed since last time. A solid
// fill is the same at any size, so it is one pixel. Its opacity is applied
// when it is drawn.
export function uploadFillTexture(
  textures: SourceTextures,
  sourceKey: string,
  fill: FillPaint,
  bandWidth: number,
  bandHeight: number,
  { preview }: { preview?: boolean },
) {
  const { gl } = textures;
  const scale =
    fill.kind === "solid"
      ? 0
      : Math.min(1, MAX_FILL_TEXTURE_SIZE / Math.max(bandWidth, bandHeight, 1));
  const size = {
    width: Math.max(1, Math.round(bandWidth * scale)),
    height: Math.max(1, Math.round(bandHeight * scale)),
    scale: 1,
  };
  return generatedTexture(
    textures,
    sourceKey,
    FILL_RASTER,
    fill,
    size,
    { width: bandWidth, height: bandHeight },
    Boolean(preview),
    (textureId) => {
      textures.textStorage.delete(textureId);
      const raster = fillPixels(textures, fill, size);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        raster.width,
        raster.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        raster.pixels,
      );
      return true;
    },
  );
}

// The pixels of `fill` at `size`, drawn unless clips filled alike drew them
// recently.
function fillPixels(
  textures: SourceTextures,
  fill: FillPaint,
  size: { width: number; height: number },
) {
  const paint = { ...fill, opacity: 1 };
  if (fill.kind === "solid") {
    renderStats.fillRasterizations++;
    return rasterizeFillPaint(paint, size.width, size.height);
  }
  const key = `${size.width}x${size.height} ${JSON.stringify(paint)}`;
  const kept = textures.fillPixels;
  let raster = kept.get(key);
  if (raster) {
    kept.delete(key);
  } else {
    renderStats.fillRasterizations++;
    raster = rasterizeFillPaint(paint, size.width, size.height);
    if (kept.size >= FILL_RASTERS_KEPT) {
      kept.delete(kept.keys().next().value as string);
    }
  }
  kept.set(key, raster);
  return raster;
}

// Each context's largest texture size, read once: getParameter is a
// synchronous driver query, and this runs per text clip every frame.
const maxTextureSizes = new WeakMap<WebGLRenderingContext, number>();

function maxTextureSize(gl: WebGLRenderingContext) {
  let size = maxTextureSizes.get(gl);
  if (size === undefined) {
    size = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;
    maxTextureSizes.set(gl, size);
  }
  return size;
}

// A texture size for a `width` × `height` box: whole pixels, shrunk by
// `factor` to fit the largest texture the context allows.
export function fitTextureSize(
  gl: WebGLRenderingContext,
  width: number,
  height: number,
) {
  const maxSize = maxTextureSize(gl);
  const factor = Math.min(1, maxSize / Math.max(width, height, 1));
  return {
    width: Math.max(1, Math.min(maxSize, Math.round(width * factor))),
    height: Math.max(1, Math.min(maxSize, Math.round(height * factor))),
    factor,
  };
}

// The scratch canvas text is drawn into, at `width` × `height`. Its 2D
// state needs no reset: drawText clears it and sets everything it uses.
function textCanvas(textures: SourceTextures, width: number, height: number) {
  const canvas = textures.textCanvas;
  if (!canvas) {
    textures.textCanvas = createTextCanvas(width, height);
    return textures.textCanvas;
  }
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return canvas;
}

// Draws a text clip into its texture at the full size of its box, so it
// stays sharp, when its text, style, face or the box changed since last
// time. Until its face has loaded, the previous texture is kept, or nothing
// is drawn, so the text never shows in a fallback font.
export function uploadTextTexture(
  textures: SourceTextures,
  sourceKey: string,
  text: TextStyle,
  boxWidth: number,
  boxHeight: number,
  boxScale: number,
  { preview }: { preview?: boolean },
) {
  const { gl } = textures;
  const face = resolveFontFace(text.font, text.weight, text.italic);
  // A box too large for a texture is drawn smaller, laid out the same.
  const { width, height, factor } = fitTextureSize(gl, boxWidth, boxHeight);
  const scale = boxScale * factor;
  return generatedTexture(
    textures,
    sourceKey,
    TEXT_RASTER,
    { style: text, face },
    { width, height, scale },
    { width: boxWidth, height: boxHeight },
    Boolean(preview),
    isFontFaceReady(face)
      ? (textureId) => {
          renderStats.textRasterizations++;
          const canvas = textCanvas(textures, width, height);
          if (!canvas || !drawText(canvas, text, face, width, height, scale)) {
            return false;
          }
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
          const storage = textures.textStorage.get(textureId);
          if (storage?.width === width && storage.height === height) {
            gl.texSubImage2D(
              gl.TEXTURE_2D,
              0,
              0,
              0,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              canvas as TexImageSource,
            );
          } else {
            gl.texImage2D(
              gl.TEXTURE_2D,
              0,
              gl.RGBA,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              canvas as TexImageSource,
            );
            textures.textStorage.set(textureId, { width, height });
          }
          return true;
        }
      : undefined,
  );
}
