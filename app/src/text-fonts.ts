// The fonts a Text effect can use and their loading state. A font is stored
// as its family name for fonts bundled with the app, or with a `google:` or
// `local:` prefix for Google Fonts loaded on demand and fonts installed on
// this machine, so every client knows where to load it from.
//
// The compositor draws text with Canvas 2D, which silently substitutes a
// fallback for a face that hasn't loaded yet. Faces are loaded here first,
// and a family that can't be loaded is reported missing so it is drawn in
// the default font and flagged on its device.

import { invoke, isTauri } from "@tauri-apps/api/core";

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

function quoteFamily(family: string) {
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

// Loading state, shared by every renderer and the FX panel.

// A face is "missing" once it failed to load. It is drawn in the default
// font meanwhile, but loading it is retried, since the failure may only have
// been the network dropping for a moment (#1844).
type FaceStatus = "loading" | "ready" | "missing";

// How long a missing face waits before asking for it again retries it.
export const MISSING_FONT_RETRY_MS = 5000;

const faceStatuses = new Map<string, FaceStatus>();
const pendingFaces = new Map<string, Promise<void>>();
// The faces that failed to load and when they last failed.
const missingFaces = new Map<string, { face: FontFace; failedAt: number }>();
const googleStylesheets = new Map<string, Promise<boolean>>();
let missingFonts: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
let retryOnOnline = false;

function faceKey(face: FontFace) {
  return `${face.value}|${face.weight}|${face.italic ? "italic" : "normal"}`;
}

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

/** Calls `listener` whenever a face finishes loading or a font goes missing. */
export function subscribeFonts(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Fonts that could not be loaded, as stored font values. */
export function getMissingFonts() {
  return missingFonts;
}

function markMissing(face: FontFace, key: string) {
  faceStatuses.set(key, "missing");
  missingFaces.set(key, { face, failedAt: Date.now() });
  if (!missingFonts.has(face.value)) {
    missingFonts = new Set([...missingFonts, face.value]);
  }
  listenForOnline();
}

// The font loaded after all, so it is drawn as chosen again. Its other faces
// that failed are loaded afresh the next time they are drawn.
function markAvailable(value: string) {
  if (!missingFonts.has(value)) {
    return;
  }
  missingFonts = new Set([...missingFonts].filter((font) => font !== value));
  for (const [key, entry] of missingFaces) {
    if (entry.face.value === value) {
      missingFaces.delete(key);
      faceStatuses.delete(key);
    }
  }
}

function listenForOnline() {
  if (retryOnOnline || typeof window === "undefined") {
    return;
  }
  retryOnOnline = true;
  window.addEventListener("online", () => {
    void retryMissingFonts();
  });
}

/**
 * Tries loading every face that failed to load again, such as once the
 * network is back. Fonts that load are no longer reported missing.
 */
export function retryMissingFonts() {
  return Promise.all(
    Array.from(
      missingFaces,
      ([key, { face }]) => pendingFaces.get(key) ?? startLoad(face, key),
    ),
  );
}

function getFontSet(): FontFaceSet | undefined {
  return typeof document === "undefined" ? undefined : document.fonts;
}

export function googleFontsCssUrl(
  families: readonly string[],
  face?: FontFace,
) {
  const params = families
    .map((family) => {
      const name = encodeURIComponent(family).replace(/%20/g, "+");
      return face
        ? `family=${name}:ital,wght@${face.italic ? 1 : 0},${face.weight}`
        : `family=${name}`;
    })
    .join("&");
  return `https://fonts.googleapis.com/css2?${params}&display=swap`;
}

// Adds a Google Fonts stylesheet once per URL. Resolves false when it
// can't be loaded, such as for a family Google doesn't have or while
// offline, and is fetched again the next time it is asked for.
export function loadGoogleStylesheet(url: string) {
  let loaded = googleStylesheets.get(url);
  if (!loaded) {
    loaded = new Promise<boolean>((resolve) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = url;
      link.crossOrigin = "anonymous";
      link.onload = () => resolve(true);
      link.onerror = () => {
        link.remove();
        googleStylesheets.delete(url);
        resolve(false);
      };
      document.head.append(link);
    });
    googleStylesheets.set(url, loaded);
  }
  return loaded;
}

// Whether a font installed on this machine is available, by comparing its
// text width with the generic families it would otherwise fall back to.
function isLocalFamilyAvailable(family: string) {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) {
    return true;
  }
  const sample = "mmmmmmmmmmlli10WQ@";
  return ["monospace", "serif", "sans-serif"].some((generic) => {
    context.font = `72px ${generic}`;
    const fallbackWidth = context.measureText(sample).width;
    context.font = `72px ${quoteFamily(family)}, ${generic}`;
    return context.measureText(sample).width !== fallbackWidth;
  });
}

async function loadFace(face: FontFace, fonts: FontFaceSet) {
  const choice = parseFontChoice(face.value);
  const spec = formatFontSpec(face, 32);
  if (choice.source === "local") {
    return isLocalFamilyAvailable(choice.family);
  }
  if (choice.source === "google") {
    // A family without the requested weight or style fails as a whole, so
    // fall back to the family's own defaults, which the browser synthesises
    // bold and italic from.
    const loaded =
      (await loadGoogleStylesheet(googleFontsCssUrl([choice.family], face))) ||
      (await loadGoogleStylesheet(googleFontsCssUrl([choice.family])));
    if (!loaded) {
      return false;
    }
  }
  const faces = await fonts.load(spec);
  return faces.length > 0;
}

/**
 * Whether the face can be drawn now. Starts loading it when it can't, and
 * notifies subscribers once it has loaded or turned out to be missing.
 * Always true outside a document, where there is nothing to load.
 */
export function isFontFaceReady(face: FontFace) {
  const fonts = getFontSet();
  if (!fonts) {
    return true;
  }
  const key = faceKey(face);
  const status = faceStatuses.get(key);
  if (status === "ready" || status === "missing") {
    // A missing font is drawn in the default font, so it holds nothing back.
    return true;
  }
  if (!status) {
    void loadFontFace(face);
  }
  return false;
}

/**
 * Loads the face, resolving once it is ready or reported missing. A face
 * that failed to load is tried again once `MISSING_FONT_RETRY_MS` has passed.
 */
export function loadFontFace(face: FontFace) {
  const fonts = getFontSet();
  const key = faceKey(face);
  if (!fonts || faceStatuses.get(key) === "ready") {
    return Promise.resolve();
  }
  const pending = pendingFaces.get(key);
  if (pending) {
    return pending;
  }
  const missing = missingFaces.get(key);
  if (missing && Date.now() - missing.failedAt < MISSING_FONT_RETRY_MS) {
    return Promise.resolve();
  }
  return startLoad(face, key);
}

function startLoad(face: FontFace, key: string) {
  const fonts = getFontSet();
  if (!fonts) {
    return Promise.resolve();
  }
  if (!faceStatuses.has(key)) {
    faceStatuses.set(key, "loading");
  }
  const load = (async () => {
    let available: boolean;
    try {
      available = await loadFace(face, fonts);
    } catch {
      available = false;
    }
    pendingFaces.delete(key);
    if (available) {
      faceStatuses.set(key, "ready");
      missingFaces.delete(key);
      markAvailable(face.value);
      // A Google font loading again means the network is back, so the
      // others that failed are worth another try.
      if (
        parseFontChoice(face.value).source === "google" &&
        missingFaces.size > 0
      ) {
        void retryMissingFonts();
      }
    } else {
      markMissing(face, key);
    }
    notify();
  })();
  pendingFaces.set(key, load);
  return load;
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

export type LocalFontData = { family: string };

type LocalFontWindow = Window & {
  queryLocalFonts?: () => Promise<LocalFontData[]>;
};

// Where installed fonts can be listed from: the Local Font Access API, or
// the native app's own command where the webview lacks it (WKWebView and
// WebKitGTK).
export type LocalFontSources = {
  queryLocalFonts?: () => Promise<LocalFontData[]>;
  listNativeFontFamilies?: () => Promise<string[]>;
};

function getLocalFontSources(): LocalFontSources {
  if (typeof window === "undefined") {
    return {};
  }
  const query = (window as LocalFontWindow).queryLocalFonts;
  return {
    queryLocalFonts:
      typeof query === "function" ? () => query.call(window) : undefined,
    listNativeFontFamilies: isTauri()
      ? () => invoke<string[]>("list_font_families")
      : undefined,
  };
}

export function canQueryLocalFonts(sources = getLocalFontSources()) {
  return Boolean(sources.queryLocalFonts || sources.listNativeFontFamilies);
}

/**
 * Families installed on this machine, via the Local Font Access API, which
 * asks for permission first, or else the native app. Empty where neither is
 * available.
 */
export async function queryLocalFontFamilies(sources = getLocalFontSources()) {
  let families: string[] = [];
  if (sources.queryLocalFonts) {
    families = (await sources.queryLocalFonts()).map((font) => font.family);
  } else if (sources.listNativeFontFamilies) {
    families = await sources.listNativeFontFamilies();
  }
  return Array.from(new Set(families)).sort((left, right) =>
    left.localeCompare(right),
  );
}
