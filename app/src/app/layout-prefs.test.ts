import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FX_PANEL_HEIGHT_STORAGE_KEY,
  FX_PANEL_MIN_HEIGHT,
  FX_PANEL_RESERVED_HEIGHT,
  INSPECTOR_COLLAPSED_STORAGE_KEY,
  LABEL_WIDTH_DEFAULT,
  LABEL_WIDTH_MAX,
  LABEL_WIDTH_MIN,
  LABEL_WIDTH_STORAGE_KEY,
  PHONE_LABEL_WIDTH,
  PREVIEW_DEFAULT_WIDTH,
  PREVIEW_MIN_WIDTH,
  PREVIEW_RESERVED_WIDTH,
  PREVIEW_TIMELINE_MIN_WIDTH,
  PREVIEW_WIDTH_STORAGE_KEY,
} from "./constants.ts";
import {
  clampLabelWidth,
  fxPanelRow,
  getFxPanelMaxHeight,
  getPreviewMaxWidth,
  readFxPanelHeight,
  readInspectorCollapsed,
  readLabelWidth,
  readPreviewWidth,
} from "./layout-prefs.ts";

describe("layout prefs", () => {
  it("keeps label widths in range", () => {
    assert.equal(clampLabelWidth(0), LABEL_WIDTH_MIN);
    assert.equal(clampLabelWidth(10_000), LABEL_WIDTH_MAX);
    assert.equal(clampLabelWidth(200.4), 200);
  });

  it("keeps phone label widths in their own range", () => {
    assert.equal(clampLabelWidth(0, PHONE_LABEL_WIDTH), PHONE_LABEL_WIDTH.min);
    assert.equal(
      clampLabelWidth(LABEL_WIDTH_DEFAULT, PHONE_LABEL_WIDTH),
      PHONE_LABEL_WIDTH.max,
    );
    assert.equal(readLabelWidth(PHONE_LABEL_WIDTH), PHONE_LABEL_WIDTH.default);
  });

  it("falls back to defaults without a window", () => {
    assert.equal(readLabelWidth(), LABEL_WIDTH_DEFAULT);
    assert.equal(readPreviewWidth(), PREVIEW_DEFAULT_WIDTH);
    assert.equal(readInspectorCollapsed(), false);
  });

  it("leaves the preview unlimited before the grid is measured", () => {
    assert.equal(getPreviewMaxWidth(0, LABEL_WIDTH_DEFAULT), Infinity);
  });

  it("has no fixed cap on a wide grid", () => {
    assert.equal(
      getPreviewMaxWidth(3000, 200),
      3000 - PREVIEW_RESERVED_WIDTH - 200 - PREVIEW_TIMELINE_MIN_WIDTH,
    );
  });

  it("keeps the timeline area 80px past the current layer headers", () => {
    assert.equal(PREVIEW_TIMELINE_MIN_WIDTH, 80);
    for (const labelWidth of [LABEL_WIDTH_MIN, 240, LABEL_WIDTH_MAX]) {
      const gridWidth = 1400;
      const previewWidth = getPreviewMaxWidth(gridWidth, labelWidth);
      assert.equal(
        gridWidth - PREVIEW_RESERVED_WIDTH - labelWidth - previewWidth,
        PREVIEW_TIMELINE_MIN_WIDTH,
      );
    }
  });

  it("reserves the Media drawer's column", () => {
    assert.equal(
      getPreviewMaxWidth(1400, 240, 336),
      getPreviewMaxWidth(1400, 240) - 336,
    );
  });

  it("falls back to the minimum on a narrow grid", () => {
    assert.equal(
      getPreviewMaxWidth(100, LABEL_WIDTH_DEFAULT),
      PREVIEW_MIN_WIDTH,
    );
    assert.equal(
      getPreviewMaxWidth(
        PREVIEW_RESERVED_WIDTH +
          LABEL_WIDTH_MAX +
          PREVIEW_TIMELINE_MIN_WIDTH +
          PREVIEW_MIN_WIDTH +
          10,
        LABEL_WIDTH_MAX,
        400,
      ),
      PREVIEW_MIN_WIDTH,
    );
  });
});

describe("FX panel height", () => {
  const readStored = (stored: string | null) => {
    const original = globalThis.window;
    Object.assign(globalThis, {
      window: {
        localStorage: {
          getItem: (key: string) =>
            key === FX_PANEL_HEIGHT_STORAGE_KEY ? stored : null,
        },
      },
    });
    try {
      return readFxPanelHeight();
    } finally {
      Object.assign(globalThis, { window: original });
    }
  };

  it("is null until resized, and restores a resized height", () => {
    assert.equal(readFxPanelHeight(), null);
    assert.equal(readStored(null), null);
    assert.equal(readStored("tall"), null);
    assert.equal(readStored("300.4"), 300);
    assert.equal(readStored("10"), FX_PANEL_MIN_HEIGHT);
  });

  it("leaves the editor its reserved height, down to the minimum", () => {
    assert.equal(getFxPanelMaxHeight(800), 800 - FX_PANEL_RESERVED_HEIGHT);
    assert.equal(getFxPanelMaxHeight(200), FX_PANEL_MIN_HEIGHT);
  });
});

// Runs read with a fake window whose localStorage holds stored, or whose
// getItem throws (as it does when storage access is blocked) when stored is
// "throw".
function withStorage<T>(
  stored: Record<string, string> | "throw",
  read: () => T,
): T {
  const original = globalThis.window;
  Object.assign(globalThis, {
    window: {
      localStorage: {
        getItem: (key: string) => {
          if (stored === "throw") {
            throw new Error("storage blocked");
          }
          return stored[key] ?? null;
        },
      },
    },
  });
  try {
    return read();
  } finally {
    Object.assign(globalThis, { window: original });
  }
}

describe("stored layout prefs", () => {
  it("restores a saved label width, kept in range", () => {
    const read = (value: string) =>
      withStorage({ [LABEL_WIDTH_STORAGE_KEY]: value }, () => readLabelWidth());
    assert.equal(read("210.6"), 211);
    assert.equal(read("1"), LABEL_WIDTH_MIN);
    assert.equal(read("99999"), LABEL_WIDTH_MAX);
    assert.equal(read("wide"), LABEL_WIDTH_DEFAULT);
    assert.equal(
      withStorage({}, () => readLabelWidth()),
      LABEL_WIDTH_DEFAULT,
    );
    assert.equal(
      withStorage({ [PHONE_LABEL_WIDTH.storageKey]: "1" }, () =>
        readLabelWidth(PHONE_LABEL_WIDTH),
      ),
      PHONE_LABEL_WIDTH.min,
    );
  });

  it("restores whether the inspector was collapsed", () => {
    assert.equal(
      withStorage({ [INSPECTOR_COLLAPSED_STORAGE_KEY]: "true" }, () =>
        readInspectorCollapsed(),
      ),
      true,
    );
    assert.equal(
      withStorage({ [INSPECTOR_COLLAPSED_STORAGE_KEY]: "false" }, () =>
        readInspectorCollapsed(),
      ),
      false,
    );
    assert.equal(
      withStorage({}, () => readInspectorCollapsed()),
      false,
    );
  });

  it("restores a resized preview width, down to the minimum", () => {
    const read = (value: string) =>
      withStorage({ [PREVIEW_WIDTH_STORAGE_KEY]: value }, () =>
        readPreviewWidth(),
      );
    assert.equal(read("500.4"), 500);
    assert.equal(read("1"), PREVIEW_MIN_WIDTH);
    assert.equal(read("0"), PREVIEW_DEFAULT_WIDTH);
    assert.equal(read("wide"), PREVIEW_DEFAULT_WIDTH);
    assert.equal(
      withStorage({}, () => readPreviewWidth()),
      PREVIEW_DEFAULT_WIDTH,
    );
  });

  it("falls back to defaults when storage can't be read", () => {
    assert.equal(
      withStorage("throw", () => readLabelWidth()),
      LABEL_WIDTH_DEFAULT,
    );
    assert.equal(
      withStorage("throw", () => readLabelWidth(PHONE_LABEL_WIDTH)),
      PHONE_LABEL_WIDTH.default,
    );
    assert.equal(
      withStorage("throw", () => readInspectorCollapsed()),
      false,
    );
    assert.equal(
      withStorage("throw", () => readFxPanelHeight()),
      null,
    );
    assert.equal(
      withStorage("throw", () => readPreviewWidth()),
      PREVIEW_DEFAULT_WIDTH,
    );
  });
});

describe("FX panel row", () => {
  it("caps the resized height at what the editor leaves", () => {
    assert.equal(
      fxPanelRow(320),
      `minmax(0, min(320px, calc(100% - ${FX_PANEL_RESERVED_HEIGHT}px)))`,
    );
  });
});
