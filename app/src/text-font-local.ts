// Listing the fonts installed on this machine (see text-fonts.ts).

import { invoke, isTauri } from "@tauri-apps/api/core";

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
