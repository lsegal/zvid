import { afterEach, describe, expect, test, vi } from "vitest";
import {
  getMissingFonts,
  isFontFaceReady,
  loadFontFace,
  loadGoogleStylesheet,
  MISSING_FONT_RETRY_MS,
  resolveFontFace,
} from "./text-fonts.ts";

// A font that fails to load once, such as while the network is down, is
// loaded again later instead of staying missing until a reload (#1844).

function failFontLoads() {
  return vi.spyOn(document.fonts, "load").mockResolvedValue([]);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("missing fonts", () => {
  test("load again once the browser is back online", async () => {
    const face = resolveFontFace("Montserrat", 300, false, new Set());
    const failing = failFontLoads();
    await loadFontFace(face);
    expect(getMissingFonts().has("Montserrat")).toBe(true);
    // Drawn in the default font meanwhile, so it holds nothing back.
    expect(isFontFaceReady(face)).toBe(true);
    expect(resolveFontFace("Montserrat", 300, false).value).toBe("Inter");

    failing.mockRestore();
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => {
      expect(getMissingFonts().has("Montserrat")).toBe(false);
    });
    expect(resolveFontFace("Montserrat", 300, false).value).toBe("Montserrat");
  });

  test("load again when asked for after the retry delay", async () => {
    const face = resolveFontFace("Space Grotesk", 500, true, new Set());
    const failing = failFontLoads();
    await loadFontFace(face);
    expect(getMissingFonts().has("Space Grotesk")).toBe(true);
    failing.mockRestore();

    // Asking again straight away doesn't retry.
    const loads = vi.spyOn(document.fonts, "load");
    await loadFontFace(face);
    expect(loads).not.toHaveBeenCalled();
    expect(getMissingFonts().has("Space Grotesk")).toBe(true);

    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + MISSING_FONT_RETRY_MS);
    await loadFontFace(face);
    expect(loads).toHaveBeenCalled();
    expect(getMissingFonts().has("Space Grotesk")).toBe(false);
  });

  test("a stylesheet that failed to load is fetched again", async () => {
    // Nothing listens on port 1, so the request fails as it does offline.
    const url = `http://127.0.0.1:1/fonts-${Date.now()}.css`;
    const first = loadGoogleStylesheet(url);
    expect(await first).toBe(false);
    const second = loadGoogleStylesheet(url);
    expect(second).not.toBe(first);
    expect(await second).toBe(false);
  });
});
