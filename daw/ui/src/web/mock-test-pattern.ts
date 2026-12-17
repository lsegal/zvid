// The mock backend's preview frames: a color-bar test pattern.

/** Draws one preview frame of the test pattern. */
export type FrameRenderer = (pattern: {
  width: number;
  height: number;
  frame: number;
  capturing: boolean;
}) => Blob;

const BARS = ["#c0c0c0", "#c0c000", "#00c0c0", "#00c000", "#c000c0", "#c00000"];

/**
 * The color-bar test pattern with a sweep line, as SVG. The Rust mock sends
 * JPEG; the editor draws either, and SVG needs no canvas, so it works in
 * Node too.
 */
export const svgTestPattern: FrameRenderer = ({
  width,
  height,
  frame,
  capturing,
}) => {
  const bars = [...BARS, "#0000c0"]
    .map(
      (fill, index) =>
        `<rect x="${(index * width) / 7}" width="${width / 7 + 1}" height="${(height * 3) / 4}" fill="${fill}"/>`,
    )
    .join("");
  const sweep = (frame * 4) % width;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<defs><linearGradient id="g"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient></defs>` +
    `${bars}<rect y="${(height * 3) / 4}" width="${width}" height="${height / 4}" fill="url(#g)"/>` +
    `<rect x="${sweep - 2}" width="4" height="${height}" fill="${capturing ? "#ff6f9d" : "#eef2ff"}"/></svg>`;
  return new Blob([svg], { type: "image/svg+xml" });
};
