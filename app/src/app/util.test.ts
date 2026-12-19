import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { PALETTE } from "./constants.ts";
import type { Lane } from "./types.ts";
import {
  basename,
  buildDraggedMediaKey,
  clamp,
  getDraggedMediaFiles,
  getNextLaneNumber,
  getSwatch,
  hasDraggedFileData,
  logClient,
  normalizeMediaPath,
  pickRandom,
  pluralize,
  revokeObjectUrlIfNeeded,
  sanitizeFilenameSegment,
  stripFilenameExtension,
} from "./util.ts";

function fileItem(file: File | null) {
  return { kind: "file", type: file?.type ?? "", getAsFile: () => file };
}

function stringItem() {
  return { kind: "string", type: "text/plain", getAsFile: () => null };
}

function dataTransfer(parts: {
  types?: string[];
  files?: File[];
  items?: unknown[] | null;
}) {
  return {
    types: parts.types ?? [],
    files: parts.files ?? [],
    items: parts.items ?? [],
  } as unknown as DataTransfer;
}

describe("util", () => {
  it("clamps and pluralizes", () => {
    assert.equal(clamp(5, 0, 3), 3);
    assert.equal(clamp(-1, 0, 3), 0);
    assert.equal(pluralize(1, "clip"), "1 clip");
    assert.equal(pluralize(2, "clip"), "2 clips");
  });

  it("reads file names from either path separator", () => {
    assert.equal(basename("C:\\media\\take.mp4"), "take.mp4");
    assert.equal(basename("/media/take.mp4"), "take.mp4");
    assert.equal(basename(undefined), "");
    assert.equal(stripFilenameExtension("take.mp4"), "take");
    assert.equal(stripFilenameExtension(".mp4"), ".mp4");
    assert.equal(
      normalizeMediaPath("C:/Media/Take.MP4"),
      "c:\\media\\take.mp4",
    );
  });

  it("wraps swatches around the palette", () => {
    assert.equal(getSwatch(PALETTE.length), PALETTE[0]);
    assert.equal(getSwatch(-1), PALETTE[1]);
  });

  it("replaces characters filenames cannot hold", () => {
    assert.equal(sanitizeFilenameSegment('a:b/c*"d'), "a-b-c--d");
    assert.equal(sanitizeFilenameSegment("  "), "zvid-session");
  });

  it("keys dragged files by name, size and date", () => {
    const file = { name: "a.mp4", size: 3, lastModified: 7 } as File;
    assert.equal(buildDraggedMediaKey([file, file]), "a.mp4:3:7|a.mp4:3:7");
  });

  it("picks nothing from an empty list", () => {
    assert.equal(pickRandom([]), undefined);
    assert.equal(pickRandom(["only"]), "only");
  });

  it("keeps only media from dropped files", () => {
    const video = new File(["v"], "take.mp4", { type: "video/mp4" });
    const audio = new File(["a"], "take.wav", { type: "" });
    const text = new File(["t"], "notes.txt", { type: "text/plain" });

    assert.deepEqual(
      getDraggedMediaFiles(dataTransfer({ files: [video, text, audio] })),
      [video, audio],
    );
    assert.deepEqual(getDraggedMediaFiles(null), []);
  });

  it("falls back to file items when the drop exposes no files", () => {
    const image = new File(["i"], "still.png", { type: "image/png" });
    const text = new File(["t"], "notes.txt", { type: "text/plain" });

    assert.deepEqual(
      getDraggedMediaFiles(
        dataTransfer({
          items: [
            stringItem(),
            fileItem(null),
            fileItem(text),
            fileItem(image),
          ],
        }),
      ),
      [image],
    );
    assert.deepEqual(getDraggedMediaFiles(dataTransfer({ items: null })), []);
  });

  it("detects file data in a drag", () => {
    assert.equal(hasDraggedFileData(null), false);
    assert.equal(hasDraggedFileData(dataTransfer({ types: ["Files"] })), true);
    assert.equal(
      hasDraggedFileData(
        dataTransfer({ types: ["text/plain"], items: [fileItem(null)] }),
      ),
      true,
    );
    assert.equal(
      hasDraggedFileData(
        dataTransfer({ types: ["text/plain"], items: [stringItem()] }),
      ),
      false,
    );
    assert.equal(
      hasDraggedFileData(dataTransfer({ types: [], items: null })),
      false,
    );
  });

  it("numbers the next lane after the existing ones", () => {
    assert.equal(getNextLaneNumber([]), 1);
    assert.equal(getNextLaneNumber([{}, {}] as Lane[]), 3);
  });

  it("logs client events with an optional payload", () => {
    const info = mock.method(console, "info", () => {});
    try {
      logClient("ready");
      logClient("export", { frames: 3 });
      assert.deepEqual(
        info.mock.calls.map((call) => call.arguments),
        [["[zvid] ready"], ["[zvid] export", { frames: 3 }]],
      );
    } finally {
      info.mock.restore();
    }
  });

  it("revokes only blob object URLs", () => {
    const revoke = mock.method(URL, "revokeObjectURL", () => {});
    try {
      revokeObjectUrlIfNeeded("blob:http://localhost/abc");
      revokeObjectUrlIfNeeded("https://example.com/take.mp4");
      revokeObjectUrlIfNeeded(undefined);
      assert.deepEqual(
        revoke.mock.calls.map((call) => call.arguments),
        [["blob:http://localhost/abc"]],
      );
    } finally {
      revoke.mock.restore();
    }
  });
});
