import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MediaItem } from "./media.ts";
import {
  forcedRelinkWarning,
  listOfflineMedia,
  matchOfflineMedia,
  mediaDisplayName,
  type RelinkCandidate,
  relinkCandidateFile,
} from "./relink.ts";

function media(overrides: Partial<MediaItem> & { id: string }): MediaItem {
  return {
    name: `${overrides.id}.wav`,
    kind: "audio",
    durationSeconds: 4,
    hasAudio: true,
    hasVideo: false,
    color: "#000",
    accent: "#fff",
    previewUrl: "",
    availability: "offline",
    ...overrides,
  };
}

function candidate(
  name: string,
  extra: Partial<RelinkCandidate<string>> = {},
): RelinkCandidate<string> {
  return { name, source: `file:${name}`, ...extra };
}

describe("mediaDisplayName", () => {
  it("prefers the media name", () => {
    assert.equal(
      mediaDisplayName(
        media({ id: "a", name: "Kick.wav", sourcePath: "/x/y.wav" }),
      ),
      "Kick.wav",
    );
  });

  it("falls back to the source path basename, keeping its case", () => {
    assert.equal(
      mediaDisplayName(
        media({ id: "a", name: "", sourcePath: "C:\\Audio\\Loops\\Snare.WAV" }),
      ),
      "Snare.WAV",
    );
  });

  it("uses the whole path when it has no segments", () => {
    assert.equal(
      mediaDisplayName(media({ id: "a", name: "", sourcePath: "/" })),
      "/",
    );
  });

  it("falls back to the id without a name or source path", () => {
    assert.equal(
      mediaDisplayName(media({ id: "media-7", name: "" })),
      "media-7",
    );
  });
});

describe("relinkCandidateFile", () => {
  it("reports the path when known and the name otherwise", () => {
    assert.equal(
      relinkCandidateFile(candidate("a.wav", { path: "/x/a.wav" })),
      "/x/a.wav",
    );
    assert.equal(relinkCandidateFile(candidate("a.wav")), "a.wav");
  });
});

describe("listOfflineMedia", () => {
  it("lists media that is not ready with clip counts and state", () => {
    const offline = media({
      id: "off",
      name: "",
      sourcePath: "/sessions/Vocals.wav",
      lastError: "File not found",
    });
    const hydrating = media({ id: "hyd", availability: "hydrating" });
    const ready = media({ id: "ok", availability: "ready" });

    const entries = listOfflineMedia(
      [offline, ready, hydrating],
      [{ mediaId: "off" }, { mediaId: "ok" }, {}, { mediaId: "off" }],
    );

    assert.deepEqual(entries, [
      {
        item: offline,
        displayName: "Vocals.wav",
        sourcePath: "/sessions/Vocals.wav",
        clipCount: 2,
        state: "offline",
        lastError: "File not found",
      },
      {
        item: hydrating,
        displayName: "hyd.wav",
        sourcePath: undefined,
        clipCount: 0,
        state: "hydrating",
        lastError: undefined,
      },
    ]);
  });

  it("returns nothing when all media is ready", () => {
    assert.deepEqual(
      listOfflineMedia(
        [media({ id: "ok", availability: "ready" })],
        [{ mediaId: "ok" }],
      ),
      [],
    );
  });
});

describe("forcedRelinkWarning", () => {
  it("accepts a file with the same name, ignoring case and folders", () => {
    const item = media({ id: "a", name: "Kick.WAV" });
    assert.equal(
      forcedRelinkWarning(item, candidate("/new/place/kick.wav")),
      undefined,
    );
  });

  it("accepts a file matching the source path basename", () => {
    const item = media({
      id: "a",
      name: "Renamed clip",
      sourcePath: "D:\\old\\take1.wav",
    });
    assert.equal(forcedRelinkWarning(item, candidate("TAKE1.wav")), undefined);
  });

  it("warns when the picked file name differs", () => {
    const item = media({ id: "a", name: "Kick.wav" });
    assert.equal(
      forcedRelinkWarning(item, candidate("/new/Snare.wav")),
      "Snare.wav does not match the original file name Kick.wav",
    );
  });

  it("warns using the source path name when the item has no name", () => {
    const item = media({ id: "a", name: "", sourcePath: "/old/Bass.wav" });
    assert.equal(
      forcedRelinkWarning(item, candidate("Lead.wav")),
      "Lead.wav does not match the original file name Bass.wav",
    );
  });

  it("compares a pathless candidate name as a whole", () => {
    const item = media({ id: "a", name: "Kick.wav" });
    assert.equal(
      forcedRelinkWarning(item, candidate("/")),
      "/ does not match the original file name Kick.wav",
    );
  });
});

describe("matchOfflineMedia", () => {
  it("matches by exact id before name", () => {
    const kick = media({ id: "kick", name: "Kick.wav" });
    const snare = media({ id: "snare", name: "Snare.wav" });
    const byId = candidate("Snare.wav", { id: "kick" });
    const byName = candidate("snare.WAV");

    const result = matchOfflineMedia([kick, snare], [byName, byId]);

    assert.deepEqual(result.matches, [
      { item: kick, candidate: byId },
      { item: snare, candidate: byName },
    ]);
    assert.deepEqual(result.unmatched, []);
    assert.deepEqual(result.ambiguous, []);
  });

  it("falls back to name matching when the id is unknown or already claimed", () => {
    const kick = media({ id: "kick", name: "Kick.wav" });
    const first = candidate("Other.wav", { id: "kick" });
    const second = candidate("Kick.wav", { id: "kick" });
    const unknown = candidate("Missing.wav", { id: "nope" });

    const result = matchOfflineMedia([kick], [first, second, unknown]);

    assert.deepEqual(result.matches, [{ item: kick, candidate: first }]);
    assert.deepEqual(result.unmatched, [second, unknown]);
    assert.deepEqual(result.ambiguous, []);
  });

  it("matches by the source path basename and uses each item once", () => {
    const item = media({
      id: "a",
      name: "Display",
      sourcePath: "C:\\rec\\Take.wav",
    });
    const first = candidate("/new/take.wav");
    const second = candidate("take.wav");

    const result = matchOfflineMedia([item], [first, second]);

    assert.deepEqual(result.matches, [{ item, candidate: first }]);
    assert.deepEqual(result.unmatched, [second]);
  });

  it("breaks name collisions by the longest matching path suffix", () => {
    const verseA = media({
      id: "va",
      name: "vox.wav",
      sourcePath: "/song/verse/a/vox.wav",
    });
    const verseB = media({
      id: "vb",
      name: "vox.wav",
      sourcePath: "/song/verse/b/vox.wav",
    });
    const noPath = media({ id: "np", name: "vox.wav" });
    const pick = candidate("vox.wav", { path: "/backup/Verse/B/vox.wav" });

    const result = matchOfflineMedia([verseA, verseB, noPath], [pick]);

    assert.deepEqual(result.matches, [{ item: verseB, candidate: pick }]);
    assert.deepEqual(result.ambiguous, []);
  });

  it("scores the candidate name as its path when no path is given", () => {
    const a = media({ id: "a", name: "vox.wav", sourcePath: "/x/a/vox.wav" });
    const b = media({ id: "b", name: "vox.wav", sourcePath: "/x/b/vox.wav" });
    const pick = candidate("a\\vox.wav");

    const result = matchOfflineMedia([a, b], [pick]);

    assert.deepEqual(result.matches, [{ item: a, candidate: pick }]);
  });

  it("reports ties instead of guessing", () => {
    const a = media({ id: "a", name: "vox.wav", sourcePath: "/one/vox.wav" });
    const b = media({ id: "b", name: "vox.wav", sourcePath: "/two/vox.wav" });
    const c = media({
      id: "c",
      name: "vox.wav",
      sourcePath: "/three/x/vox.wav",
    });
    const pick = candidate("vox.wav", { path: "/elsewhere/vox.wav" });

    const result = matchOfflineMedia([a, b, c], [pick]);

    assert.deepEqual(result.matches, []);
    assert.deepEqual(result.unmatched, []);
    assert.deepEqual(result.ambiguous, [{ candidate: pick, items: [a, b, c] }]);
  });

  it("claims id matches before resolving name collisions", () => {
    const a = media({ id: "a", name: "vox.wav" });
    const b = media({ id: "b", name: "vox.wav" });
    const byName = candidate("vox.wav");
    const byId = candidate("whatever.wav", { id: "b" });

    const result = matchOfflineMedia([a, b], [byName, byId]);

    assert.deepEqual(result.matches, [
      { item: b, candidate: byId },
      { item: a, candidate: byName },
    ]);
    assert.deepEqual(result.ambiguous, []);
    assert.deepEqual(result.unmatched, []);
  });

  it("reports candidates that match no offline media", () => {
    const pick = candidate("nothing.wav");
    const ready = media({ id: "r", name: "nothing.wav" });

    assert.deepEqual(matchOfflineMedia([], [pick]), {
      matches: [],
      unmatched: [pick],
      ambiguous: [],
    });
    assert.deepEqual(
      matchOfflineMedia([ready], [pick, candidate("x.wav")]).unmatched,
      [candidate("x.wav")],
    );
  });
});
