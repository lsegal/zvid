import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { INITIAL_PROJECT_STATE } from "../../app/constants.ts";
import { patchProjectState } from "../../app/session-project.ts";
import type { ProjectState } from "../../app/types.ts";
import type { MediaItem } from "../../media.ts";
import { addMediaToSourceTrack } from "../../source-track-media.ts";
import { ControlFailure, type ControlHost } from "../types.ts";
import { clipCommands } from "./clips.ts";

function command(name: string) {
  const found = clipCommands.find((entry) => entry.name === name);
  assert.ok(found, `missing command ${name}`);
  return found;
}

function mediaItem(id: string): MediaItem {
  return {
    id,
    name: `${id}.mp4`,
    kind: "video",
    durationSeconds: 8,
    width: 1280,
    height: 720,
    hasAudio: true,
    hasVideo: true,
    color: "#336699",
    accent: "#6699cc",
    previewUrl: `blob:${id}`,
    availability: "ready",
  };
}

// A project with one source track holding one 8-second video.
function projectWithMedia(): ProjectState {
  const items = [mediaItem("media-1")];
  return patchProjectState(INITIAL_PROJECT_STATE, {
    mediaItems: items,
    ...addMediaToSourceTrack(INITIAL_PROJECT_STATE, items, {
      kind: "new-track",
    }),
  });
}

type CommitUpdater = (current: ProjectState) => ProjectState;

// Only the host methods the clip commands call; everything else throws.
function fakeHost(
  initial: ProjectState,
  beforeCommit: CommitUpdater = (current) => current,
) {
  let project = initial;
  const host = {
    getProject: () => project,
    commit: (_label: string, updater: CommitUpdater) => {
      project = updater(beforeCommit(project));
    },
    selectClip: () => {},
  };
  return new Proxy(host, {
    get(target, key) {
      if (key in target) {
        return target[key as keyof typeof target];
      }
      throw new Error(`unexpected host call: ${String(key)}`);
    },
  }) as unknown as ControlHost;
}

function rejectsWith(run: () => unknown, code: string, message: RegExp) {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof ControlFailure);
    assert.equal(error.code, code);
    assert.match(error.message, message);
    return true;
  });
}

describe("add_clip media clips", () => {
  it("rejects a source clip id that names no source clip", () => {
    const project = projectWithMedia();
    const host = fakeHost(project);
    rejectsWith(
      () =>
        command("add_clip").run(host, {
          kind: "media",
          layerId: project.lanes[0].id,
          startBeats: 0,
          durationBeats: 4,
          sourceClipId: "missing-span",
        }),
      "not_found",
      /No source clip has id "missing-span"/,
    );
    assert.equal(host.getProject(), project);
  });

  it("rejects a source track id that names no source track", () => {
    const project = projectWithMedia();
    const host = fakeHost(project);
    rejectsWith(
      () =>
        command("add_clip").run(host, {
          kind: "media",
          layerId: project.lanes[0].id,
          startBeats: 0,
          durationBeats: 4,
          sourceTrackId: "missing-track",
        }),
      "not_found",
      /No source track has id "missing-track"/,
    );
  });

  it("refuses a source track that has no media yet", () => {
    const project = patchProjectState(INITIAL_PROJECT_STATE, {
      sourceTracks: [
        {
          id: "empty-track",
          name: "Camera B",
          colorIndex: 0,
          recordingPaths: [],
        },
      ],
    });
    const host = fakeHost(project);
    rejectsWith(
      () =>
        command("add_clip").run(host, {
          kind: "media",
          layerId: project.lanes[0].id,
          startBeats: 0,
          durationBeats: 4,
          sourceTrackId: "empty-track",
        }),
      "unavailable",
      /Source track "Camera B" has no media yet/,
    );
  });

  it("shows a source track from sourceStartBeats when given a track", () => {
    const project = projectWithMedia();
    const track = project.sourceTracks[0];
    const host = fakeHost(project);
    const result = command("add_clip").run(host, {
      kind: "media",
      layerId: project.lanes[0].id,
      startBeats: 8,
      durationBeats: 4,
      sourceTrackId: track.id,
      sourceStartBeats: 2,
    }) as { clip: { id: string; startBeats: number; durationBeats: number } };
    assert.equal(result.clip.startBeats, 8);
    assert.equal(result.clip.durationBeats, 4);
    const placed = host
      .getProject()
      .clips.find((clip) => clip.id === result.clip.id);
    assert.ok(placed);
    // Two beats in at the initial tempo, not from the media's start.
    assert.equal(placed.trimStartSeconds, (2 * 60) / project.bpm);
  });

  it("defaults the source position to the clip's own start", () => {
    const project = projectWithMedia();
    const host = fakeHost(project);
    const result = command("add_clip").run(host, {
      kind: "media",
      layerId: project.lanes[0].id,
      startBeats: 1,
      durationBeats: 2,
      sourceTrackId: project.sourceTracks[0].id,
    }) as { clip: { id: string } };
    const placed = host
      .getProject()
      .clips.find((clip) => clip.id === result.clip.id);
    assert.equal(placed?.trimStartSeconds, 60 / project.bpm);
  });
});

describe("update_clip", () => {
  it("leaves the project alone when the clip is gone by the commit", () => {
    const project = projectWithMedia();
    const seeded = fakeHost(project);
    const added = command("add_clip").run(seeded, {
      kind: "fill",
      layerId: project.lanes[0].id,
      startBeats: 0,
      durationBeats: 4,
    }) as { clip: { id: string } };
    const withClip = seeded.getProject();
    // Another edit lands first and deletes the clip.
    let committed: ProjectState | undefined;
    const host = fakeHost(withClip, (current) => {
      committed = patchProjectState(current, {
        clips: current.clips.filter((clip) => clip.id !== added.clip.id),
      });
      return committed;
    });
    rejectsWith(
      () =>
        command("update_clip").run(host, {
          clipId: added.clip.id,
          startBeats: 2,
        }),
      "not_found",
      new RegExp(added.clip.id),
    );
    assert.equal(host.getProject(), committed);
  });
});
