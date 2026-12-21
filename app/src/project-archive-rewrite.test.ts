import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assignArchiveMediaPaths } from "./project-archive-export.ts";
import { rewriteSessionMediaPaths } from "./project-archive-rewrite.ts";
import type { ProjectSession } from "./session.ts";

const ARCHIVE_PATHS = assignArchiveMediaPaths([
  "/music/song.wav",
  "/luts/warm.cube",
]);

describe("rewriteSessionMediaPaths", () => {
  it("keeps a track without recordings as it is", () => {
    const lane = { id: "lane-1", name: "Lane 1" };
    const rewritten = rewriteSessionMediaPaths(
      { tracks: [lane] },
      ARCHIVE_PATHS,
    );
    assert.equal(rewritten.tracks?.[0], lane);
    assert.equal("recordings" in (rewritten.tracks?.[0] ?? {}), false);
  });

  it("rewrites an older session's main audio, mapped or not", () => {
    assert.equal(
      rewriteSessionMediaPaths(
        { audioFilename: " /music/song.wav " },
        ARCHIVE_PATHS,
      ).audioFilename,
      "media/song.wav",
    );
    assert.equal(
      rewriteSessionMediaPaths(
        { audioFilename: "/music/other.wav" },
        ARCHIVE_PATHS,
      ).audioFilename,
      "/music/other.wav",
    );
    // An empty name is not a linked path and stays empty.
    const empty = rewriteSessionMediaPaths(
      { audioFilename: "" },
      ARCHIVE_PATHS,
    );
    assert.equal(empty.audioFilename, "");
    // Without main audio the field is not added.
    assert.equal(
      "audioFilename" in rewriteSessionMediaPaths({}, ARCHIVE_PATHS),
      false,
    );
  });

  it("rewrites a custom LUT's .cube path and leaves built-in LUTs", () => {
    const session: ProjectSession = {
      effects: [
        {
          id: "custom",
          trackId: "lane-1",
          effectName: "LUT",
          parameters: { LUT: { stringValue: "Custom:/luts/warm.cube" } },
        },
        {
          id: "builtin",
          trackId: "lane-1",
          effectName: "LUT",
          parameters: { LUT: { stringValue: "builtin:teal-orange" } },
        },
      ],
    };
    const rewritten = rewriteSessionMediaPaths(session, ARCHIVE_PATHS);
    assert.deepEqual(
      rewritten.effects?.map((effect) => effect.parameters),
      [
        { LUT: { stringValue: "Custom:media/warm.cube" } },
        { LUT: { stringValue: "builtin:teal-orange" } },
      ],
    );
    assert.equal(rewritten.effects?.[1], session.effects?.[1]);
    assert.equal(
      session.effects?.[0]?.parameters?.LUT?.stringValue,
      "Custom:/luts/warm.cube",
    );
  });
});
