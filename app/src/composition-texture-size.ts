// The largest texture a WebGL context allows, and sizes that fit in it.

// Each context's largest texture size, read once: getParameter is a
// synchronous driver query, and this runs per text clip every frame.
const maxTextureSizes = new WeakMap<WebGLRenderingContext, number>();

export function maxTextureSize(gl: WebGLRenderingContext) {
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
