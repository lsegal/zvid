// The fonts a Text effect can use and their loading state. A font is stored
// as its family name for fonts bundled with the app, or with a `google:` or
// `local:` prefix for Google Fonts loaded on demand and fonts installed on
// this machine, so every client knows where to load it from.
//
// The compositor draws text with Canvas 2D, which silently substitutes a
// fallback for a face that hasn't loaded yet. Faces are loaded here first,
// and a family that can't be loaded is reported missing so it is drawn in
// the default font and flagged on its device.

import {
  DEFAULT_FONT_FAMILY,
  type FontFace,
  findBundledFont,
  formatFontChoice,
  getFontWeights,
  nearestFontWeight,
  parseFontChoice,
} from "./text-font-catalog.ts";
import { getMissingFonts, loadFontFace } from "./text-font-loading.ts";

export {
  BUNDLED_FONTS,
  type BundledFont,
  DEFAULT_FONT_FAMILY,
  FONT_WEIGHT_LABELS,
  FONT_WEIGHTS,
  type FontChoice,
  type FontFace,
  type FontSource,
  findBundledFont,
  formatFontChoice,
  formatFontFamily,
  formatFontSpec,
  GOOGLE_FONTS,
  getFontWeightLabels,
  getFontWeights,
  nearestFontWeight,
  parseFontChoice,
  parseFontWeight,
  readFontWeightLabel,
} from "./text-font-catalog.ts";
export {
  getMissingFonts,
  googleFontsCssUrl,
  isFontFaceReady,
  loadFontFace,
  loadGoogleStylesheet,
  MISSING_FONT_RETRY_MS,
  retryMissingFonts,
  subscribeFonts,
} from "./text-font-loading.ts";
export {
  canQueryLocalFonts,
  type LocalFontData,
  type LocalFontSources,
  queryLocalFontFamilies,
} from "./text-font-local.ts";

/**
 * The face the compositor draws: the chosen font at its nearest available
 * weight, or the default font when `missing` holds the chosen font.
 */
export function resolveFontFace(
  value: string,
  weight: number,
  italic: boolean,
  missing: ReadonlySet<string> = getMissingFonts(),
): FontFace {
  const choice = parseFontChoice(value);
  const usable = missing.has(formatFontChoice(choice))
    ? parseFontChoice(DEFAULT_FONT_FAMILY)
    : choice;
  return {
    value: formatFontChoice(usable),
    cssFamily:
      usable.source === "bundled"
        ? (findBundledFont(usable.family)?.cssFamily ?? usable.family)
        : usable.family,
    weight: nearestFontWeight(weight, getFontWeights(usable)),
    italic,
  };
}

/** Loads the face each text style draws in, as `loadFontFace` does. */
export function loadTextFaces(
  styles: Iterable<
    { font: string; weight: number; italic: boolean } | undefined
  >,
) {
  return Promise.all(
    Array.from(styles, (style) =>
      style
        ? loadFontFace(resolveFontFace(style.font, style.weight, style.italic))
        : undefined,
    ),
  );
}
