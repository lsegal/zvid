// The store of textures each media, fill or text source is drawn from,
// and their lifetime across composition draws.
import { RasterCache } from "./composition-raster-cache.ts";
import type { rasterizeFillPaint } from "./fill-paint.ts";
import type { TextCanvas } from "./text-render.ts";

// A source's texture is deleted once this many compositions have been drawn
// without it, so hiding a clip for a moment doesn't redraw its texture.
export const TEXTURE_GRACE_DRAWS = 120;

// What a video texture's storage was allocated at, and the frame it holds:
// the element's source (null when unknown, so the next draw uploads), its
// presented-frame count, and its time, or -1 while frame callbacks name
// the frame instead.
export type VideoUpload = {
  width: number;
  height: number;
  source: string | null;
  count: number;
  time: number;
};

// The texture each media, fill or text source is drawn from.
export type SourceTextures = {
  gl: WebGLRenderingContext;
  textureMap: Map<string, WebGLTexture>;
  readyTextureIds: Set<string>;
  // The rasters each fill or text source has drawn, so it is only redrawn
  // when its paint, text or size changes.
  rasters: RasterCache;
  // Compositions drawn, and the one each texture was last used in.
  drawCount: number;
  textureLastDrawn: Map<string, number>;
  videoUploads: Map<string, VideoUpload>;
  // The picture each image clip's texture holds.
  imageUploads: Map<string, TexImageSource>;
  // The size each text raster's texture storage was allocated at, so a
  // redraw at the same size writes into it rather than reallocating.
  textStorage: Map<string, { width: number; height: number }>;
  // The canvas text is drawn into before it is uploaded, reused across
  // redraws and resized only when the box changes.
  textCanvas: TextCanvas | undefined;
  // Recently drawn gradient pixels, by paint and size, least recent first.
  fillPixels: Map<string, ReturnType<typeof rasterizeFillPaint>>;
};

export function createSourceTextures(gl: WebGLRenderingContext) {
  return {
    gl,
    textureMap: new Map<string, WebGLTexture>(),
    readyTextureIds: new Set<string>(),
    rasters: new RasterCache(),
    drawCount: 0,
    textureLastDrawn: new Map<string, number>(),
    videoUploads: new Map<string, VideoUpload>(),
    imageUploads: new Map<string, TexImageSource>(),
    textStorage: new Map<string, { width: number; height: number }>(),
    textCanvas: undefined as TextCanvas | undefined,
    fillPixels: new Map<string, ReturnType<typeof rasterizeFillPaint>>(),
  };
}

export function getOrCreateTexture(textures: SourceTextures, id: string) {
  textures.textureLastDrawn.set(id, textures.drawCount);
  const existing = textures.textureMap.get(id);
  if (existing) {
    return existing;
  }

  const { gl } = textures;
  const texture = gl.createTexture();
  if (!texture) {
    throw new Error("Failed to allocate WebGL texture.");
  }

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  textures.textureMap.set(id, texture);
  return texture;
}

// Deletes a source's texture and everything known about what it holds.
export function releaseTexture(textures: SourceTextures, id: string) {
  const texture = textures.textureMap.get(id);
  if (texture) {
    textures.gl.deleteTexture(texture);
  }
  textures.textureMap.delete(id);
  textures.readyTextureIds.delete(id);
  textures.rasters.release(id);
  textures.textureLastDrawn.delete(id);
  textures.videoUploads.delete(id);
  textures.imageUploads.delete(id);
  textures.textStorage.delete(id);
}

export function releaseAllTextures(textures: SourceTextures) {
  for (const texture of textures.textureMap.values()) {
    textures.gl.deleteTexture(texture);
  }
  textures.textureMap.clear();
  textures.readyTextureIds.clear();
  textures.rasters.clear();
  textures.textureLastDrawn.clear();
  textures.videoUploads.clear();
  textures.imageUploads.clear();
  textures.textStorage.clear();
  textures.textCanvas = undefined;
  textures.fillPixels.clear();
}

// Starts drawing a composition: deletes the textures of videos no longer in
// `mediaRefs` and of sources not drawn in the last `graceDraws` draws.
export function beginTextureDraw(
  textures: SourceTextures,
  mediaRefs: Map<string, HTMLMediaElement>,
  graceDraws = TEXTURE_GRACE_DRAWS,
) {
  textures.drawCount += 1;
  for (const id of textures.videoUploads.keys()) {
    if (!mediaRefs.has(id)) {
      releaseTexture(textures, id);
    }
  }
  for (const [id, drawn] of textures.textureLastDrawn) {
    if (textures.drawCount - drawn > graceDraws) {
      releaseTexture(textures, id);
    }
  }
}
