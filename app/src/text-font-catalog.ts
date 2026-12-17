// The fonts a Text effect can use: the stored font values, the bundled
// fonts and their weights, and the CSS that draws a face (see text-fonts.ts).

export type FontSource = "bundled" | "google" | "local";

export type FontChoice = { source: FontSource; family: string };

export type BundledFont = {
  family: string;
  // The family name its `@font-face` rules register (see text-fonts.css).
  cssFamily: string;
  weights: readonly number[];
};

export const FONT_WEIGHTS = [
  { label: "Thin", value: 100 },
  { label: "Extra Light", value: 200 },
  { label: "Light", value: 300 },
  { label: "Regular", value: 400 },
  { label: "Medium", value: 500 },
  { label: "Semibold", value: 600 },
  { label: "Bold", value: 700 },
  { label: "Extra Bold", value: 800 },
  { label: "Black", value: 900 },
] as const;

export const FONT_WEIGHT_LABELS: readonly string[] = FONT_WEIGHTS.map(
  (weight) => weight.label,
);

const ALL_WEIGHTS = FONT_WEIGHTS.map((weight) => weight.value);

export const BUNDLED_FONTS: readonly BundledFont[] = [
  { family: "Inter", cssFamily: "Inter Variable", weights: ALL_WEIGHTS },
  {
    family: "Montserrat",
    cssFamily: "Montserrat Variable",
    weights: ALL_WEIGHTS,
  },
  {
    family: "Playfair Display",
    cssFamily: "Playfair Display Variable",
    weights: [400, 500, 600, 700, 800, 900],
  },
  { family: "Bebas Neue", cssFamily: "Bebas Neue", weights: [400] },
  { family: "Anton", cssFamily: "Anton", weights: [400] },
  {
    family: "Space Grotesk",
    cssFamily: "Space Grotesk",
    weights: [400, 500, 700],
  },
  {
    family: "IBM Plex Mono",
    cssFamily: "IBM Plex Mono",
    weights: [400, 500, 600],
  },
];

export const DEFAULT_FONT_FAMILY = "Inter";

// Popular Google Fonts families offered in the font list. Any other family
// name can be typed into the search.
export const GOOGLE_FONTS: readonly string[] = [
  "Roboto",
  "Open Sans",
  "Lato",
  "Poppins",
  "Oswald",
  "Raleway",
  "Nunito",
  "Rubik",
  "Work Sans",
  "Fira Sans",
  "Barlow Condensed",
  "Roboto Slab",
  "Roboto Mono",
  "Merriweather",
  "DM Serif Display",
  "Abril Fatface",
  "Archivo Black",
  "Alfa Slab One",
  "Righteous",
  "Bangers",
  "Lobster",
  "Pacifico",
  "Dancing Script",
  "Caveat",
  "Permanent Marker",
  "Shrikhand",
  "Monoton",
  "Press Start 2P",
];

const GENERIC_FALLBACK = "sans-serif";

export function parseFontChoice(value: string | undefined): FontChoice {
  const text = value?.trim() ?? "";
  const match = /^(google|local):\s*(.+)$/i.exec(text);
  if (match) {
    return {
      source: match[1].toLowerCase() as FontSource,
      family: match[2].trim(),
    };
  }
  return { source: "bundled", family: text || DEFAULT_FONT_FAMILY };
}

export function formatFontChoice({ source, family }: FontChoice) {
  return source === "bundled" ? family : `${source}:${family}`;
}

export function findBundledFont(family: string) {
  const name = family.trim().toLowerCase();
  return BUNDLED_FONTS.find((font) => font.family.toLowerCase() === name);
}

/** The weights the font has; every weight for fonts not bundled. */
export function getFontWeights(choice: FontChoice): readonly number[] {
  return (
    (choice.source === "bundled" && findBundledFont(choice.family)?.weights) ||
    ALL_WEIGHTS
  );
}

export function getFontWeightLabels(value: string | undefined) {
  const weights = new Set(getFontWeights(parseFontChoice(value)));
  return FONT_WEIGHTS.filter((weight) => weights.has(weight.value)).map(
    (weight) => weight.label,
  );
}

export function parseFontWeight(label: string | undefined) {
  const text = label?.trim().toLowerCase() ?? "";
  const named = FONT_WEIGHTS.find(
    (weight) => weight.label.toLowerCase() === text,
  );
  if (named) {
    return named.value;
  }
  const numeric = Number.parseFloat(text);
  return Number.isFinite(numeric) ? Math.max(1, Math.min(1000, numeric)) : 400;
}

/** The label of the weight a stored value such as `700` is closest to. */
export function readFontWeightLabel(value: string) {
  const weight = nearestFontWeight(parseFontWeight(value), ALL_WEIGHTS);
  return FONT_WEIGHTS.find((candidate) => candidate.value === weight)?.label;
}

/** The available weight closest to `weight`, preferring the heavier on a tie. */
export function nearestFontWeight(
  weight: number,
  available: readonly number[],
) {
  let best = available[0] ?? weight;
  for (const candidate of available) {
    const distance = Math.abs(candidate - weight);
    const bestDistance = Math.abs(best - weight);
    if (
      distance < bestDistance ||
      (distance === bestDistance && candidate > best)
    ) {
      best = candidate;
    }
  }
  return best;
}

export type FontFace = {
  // The stored font value, such as `google:Roboto`.
  value: string;
  cssFamily: string;
  weight: number;
  italic: boolean;
};

export function quoteFamily(family: string) {
  return `"${family.replace(/["\\]/g, "")}"`;
}

/** A CSS `font-family` list for the face, with the generic fallback. */
export function formatFontFamily(face: FontFace) {
  return `${quoteFamily(face.cssFamily)}, ${GENERIC_FALLBACK}`;
}

/** A CSS `font` shorthand for the face at `sizePx`. */
export function formatFontSpec(face: FontFace, sizePx: number) {
  return `${face.italic ? "italic " : ""}${face.weight} ${sizePx}px ${formatFontFamily(face)}`;
}
