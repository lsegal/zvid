// Loading state of font faces, shared by every renderer and the FX panel
// (see text-fonts.ts).

import {
  type FontFace,
  formatFontSpec,
  parseFontChoice,
  quoteFamily,
} from "./text-font-catalog.ts";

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
