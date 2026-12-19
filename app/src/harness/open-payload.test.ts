import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { ProjectSession } from "../session.ts";
import {
  basename,
  buildArchiveOpenPayload,
  buildFileOpenPayload,
  createPathId,
} from "./open-payload.ts";

function sessionWith(paths: string[]): ProjectSession {
  return {
    clips: paths.map((filePath) => ({ filePath })),
  } as unknown as ProjectSession;
}

describe("basename", () => {
  it("returns the last segment of forward- and back-slashed paths", () => {
    assert.equal(basename("/media/clips/intro.mp4"), "intro.mp4");
    assert.equal(basename("C:\\Users\\me\\song.wav"), "song.wav");
    assert.equal(basename("folder/sub/"), "sub");
    assert.equal(basename("plain.png"), "plain.png");
  });

  it("returns the raw path when it has no segments", () => {
    assert.equal(basename("/"), "/");
    assert.equal(basename(""), "");
  });
});

describe("createPathId", () => {
  it("is stable per path and ends with the file name", () => {
    const id = createPathId("/media/intro.mp4");
    assert.equal(id, createPathId("/media/intro.mp4"));
    assert.match(id, /^[0-9a-f]+-intro\.mp4$/);
  });

  it("differs for different paths with the same file name", () => {
    assert.notEqual(createPathId("/a/intro.mp4"), createPathId("/b/intro.mp4"));
  });

  it("hashes an empty path to zero", () => {
    assert.equal(createPathId(""), "0-");
  });
});

describe("buildFileOpenPayload", () => {
  it("opens every referenced media path as missing", () => {
    const session = {
      clips: [{ filePath: "/media/intro.mp4" }, { filePath: "  " }],
      audioFilename: "C:\\audio\\song.wav",
    } as unknown as ProjectSession;

    const payload = buildFileOpenPayload(session, "Demo");

    assert.equal(payload.session, session);
    assert.equal(payload.sessionName, "Demo");
    assert.deepEqual(payload.mediaRefs, [
      {
        id: createPathId("/media/intro.mp4"),
        path: "/media/intro.mp4",
        name: "intro.mp4",
        url: "",
        exists: false,
      },
      {
        id: createPathId("C:\\audio\\song.wav"),
        path: "C:\\audio\\song.wav",
        name: "song.wav",
        url: "",
        exists: false,
      },
    ]);
  });

  it("returns no media refs for a session without media", () => {
    const session = {} as ProjectSession;
    assert.deepEqual(buildFileOpenPayload(session, "Empty"), {
      session,
      sessionName: "Empty",
      mediaRefs: [],
    });
  });
});

describe("buildArchiveOpenPayload", () => {
  const originalCreateObjectURL = URL.createObjectURL;
  let created: Blob[];

  beforeEach(() => {
    created = [];
    URL.createObjectURL = (blob: Blob) => {
      created.push(blob);
      return `blob:test/${created.length}`;
    };
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
  });

  it("resolves media by normalized full path, then by unique name", () => {
    const byPath = new File(["a"], "intro.mp4");
    const byName = new File(["b"], "song.wav");
    const session = sessionWith([
      "C:\\Media\\Clips\\INTRO.mp4",
      "/elsewhere/song.wav",
      "/media/missing.mov",
    ]);

    const payload = buildArchiveOpenPayload(session, "Archive", [
      { path: "media//clips/intro.mp4", file: byPath },
      { path: "audio/song.wav", file: byName },
    ]);

    assert.equal(payload.session, session);
    assert.equal(payload.sessionName, "Archive");
    assert.deepEqual(
      payload.mediaRefs.map(({ name, url, exists }) => ({ name, url, exists })),
      [
        { name: "INTRO.mp4", url: "blob:test/1", exists: true },
        { name: "song.wav", url: "blob:test/2", exists: true },
        { name: "missing.mov", url: "", exists: false },
      ],
    );
    assert.deepEqual(created, [byPath, byName]);
    assert.equal(
      payload.mediaRefs[0]?.id,
      createPathId("C:\\Media\\Clips\\INTRO.mp4"),
    );
  });

  it("leaves a name shared by several bundled files unresolved", () => {
    const payload = buildArchiveOpenPayload(
      sessionWith(["/other/take.wav"]),
      "Ambiguous",
      [
        { path: "a/take.wav", file: new File(["1"], "take.wav") },
        { path: "b/TAKE.wav", file: new File(["2"], "TAKE.wav") },
      ],
    );

    assert.deepEqual(payload.mediaRefs[0]?.exists, false);
    assert.equal(payload.mediaRefs[0]?.url, "");
    assert.equal(created.length, 0);
  });

  it("still resolves an ambiguous name by its exact path", () => {
    const exact = new File(["2"], "take.wav");
    const payload = buildArchiveOpenPayload(
      sessionWith(["/b/take.wav"]),
      "Exact",
      [
        { path: "a/take.wav", file: new File(["1"], "take.wav") },
        { path: "b/take.wav", file: exact },
      ],
    );

    assert.equal(payload.mediaRefs[0]?.exists, true);
    assert.deepEqual(created, [exact]);
  });
});
