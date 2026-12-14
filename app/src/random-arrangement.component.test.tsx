import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { INITIAL_PROJECT_STATE } from "./app/constants.ts";
import { getClipEndQ } from "./app/timeline-math.ts";
import type { ProjectState } from "./app/types.ts";
import type { MediaItem } from "./media";
// The arrangement the wand builds; importing it ties this test to it.
import "./random-arrangement.ts";
import {
  EDITOR_TEST_TIMEOUT,
  renderEditor,
  testPatternVideo,
  withMedia,
} from "./component-test/editor.tsx";

// The arrangement wand builds its video layers from video sources only and
// puts audio-only sources on a separate Audio layer after them. A song that
// runs the whole arrangement becomes one uncut clip there. MIDI clips are
// left out (#1490), and so are hidden source tracks, which draw nothing
// (#1674). Stills count as picture, so a still that runs past the last video
// carries the arrangement on to its own end (#1671).

// A 440 Hz tone as a 16-bit mono WAV.
function toneWav(seconds: number) {
  const sampleRate = 8000;
  const frames = Math.round(seconds * sampleRate);
  const wav = new DataView(new ArrayBuffer(44 + frames * 2));
  const ascii = (offset: number, text: string) => {
    for (const [index, char] of [...text].entries()) {
      wav.setUint8(offset + index, char.charCodeAt(0));
    }
  };
  ascii(0, "RIFF");
  wav.setUint32(4, wav.byteLength - 8, true);
  ascii(8, "WAVEfmt ");
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, sampleRate, true);
  wav.setUint32(28, sampleRate * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  ascii(36, "data");
  wav.setUint32(40, frames * 2, true);
  for (let index = 0; index < frames; index++) {
    const sample = Math.sin((2 * Math.PI * 440 * index) / sampleRate);
    wav.setInt16(44 + index * 2, Math.round(sample * 10_000), true);
  }
  return new Blob([wav.buffer], { type: "audio/wav" });
}

// A song as the Media drawer adds a dropped WAV.
function song(seconds: number): MediaItem {
  return {
    id: "media-song",
    name: "Song.wav",
    kind: "audio",
    durationSeconds: seconds,
    sampleRate: 8000,
    channels: 1,
    hasAudio: true,
    hasVideo: false,
    color: "#444351",
    accent: "#ff6f9d",
    previewUrl: URL.createObjectURL(toneWav(seconds)),
    availability: "ready",
  };
}

test("the wand adds an Audio layer holding a full-length song uncut", {
  timeout: EDITOR_TEST_TIMEOUT,
}, async () => {
  // The song outlasts the four-second video. Each was dropped into a new
  // source track.
  await renderEditor({ project: withMedia([testPatternVideo(), song(10)]) });
  await expect
    .poll(() => document.querySelectorAll(".source-span--audio"))
    .toHaveLength(1);
  expect(document.querySelectorAll(".source-span")).toHaveLength(2);

  await page.getByRole("button", { name: "Randomize arrangement" }).click();

  const labels = () => [
    ...document.querySelectorAll<HTMLElement>("[data-lane-label-id]"),
  ];
  await expect
    .poll(() =>
      labels().map((label) => label.querySelector("span")?.textContent),
    )
    .toEqual(["Layer 1", "Layer 2", "Layer 3", "Audio"]);
  const audioLaneId = labels().at(-1)?.getAttribute("data-lane-label-id");
  const audioClips = document.querySelectorAll(
    `[data-timeline-lane-id="${audioLaneId}"] .clip-card`,
  );
  expect(audioClips).toHaveLength(1);
  expect(audioClips[0].className).toMatch(/clip-card--audio/);

  // No video layer holds a clip from the song.
  for (const label of labels().slice(0, -1)) {
    const laneId = label.getAttribute("data-lane-label-id");
    expect(
      document.querySelectorAll(
        `[data-timeline-lane-id="${laneId}"] .clip-card--audio`,
      ),
    ).toHaveLength(0);
  }
});

// `project` with a Bass track holding a 16-quarter MIDI clip.
function withMidiClip(project: ProjectState): ProjectState {
  return {
    ...project,
    sourceTracks: [
      ...project.sourceTracks,
      { id: "bass", name: "Bass", colorIndex: 2, recordingPaths: [] },
    ],
    sourceSpans: [
      ...project.sourceSpans,
      {
        id: "source-bassline",
        sourceTrackId: "bass",
        label: "Bassline",
        mediaPath: "",
        startQ: 0,
        durationSeconds: (16 * 60) / project.bpm,
        trimStartSeconds: 0,
        notes: [{ pitch: 48, start: 0, length: 1, velocity: 100 }],
        tint: "#1c2340",
        accent: "#7ca1ff",
      },
    ],
  };
}

async function openWithState(project: ProjectState) {
  let state = project;
  let status = "";
  await renderEditor({
    project,
    onState: (next) => {
      state = next.project;
      status = next.status;
    },
  });
  return { project: () => state, status: () => status };
}

test("the wand builds no windows onto MIDI clips", {
  timeout: EDITOR_TEST_TIMEOUT,
}, async () => {
  const editor = await openWithState(
    withMidiClip(withMedia([testPatternVideo()])),
  );

  await page.getByRole("button", { name: "Randomize arrangement" }).click();

  await expect
    .poll(() => editor.project().lanes.map((lane) => lane.name))
    .toEqual(["Layer 1", "Layer 2", "Layer 3", "Audio"]);
  const clips = editor.project().clips;
  expect(clips.length).toBeGreaterThan(0);
  expect(clips.filter((clip) => clip.sourceTrackId === "bass")).toEqual([]);
});

test("the wand has nothing to randomize in a MIDI-only session", {
  timeout: EDITOR_TEST_TIMEOUT,
}, async () => {
  const initial = withMidiClip(INITIAL_PROJECT_STATE);
  const editor = await openWithState(initial);

  await page.getByRole("button", { name: "Randomize arrangement" }).click();

  await expect
    .poll(editor.status)
    .toBe(
      "Open a session or import source media before randomizing the arrangement.",
    );
  expect(editor.project().lanes).toEqual(initial.lanes);
  expect(editor.project().clips).toEqual(initial.clips);
});

// `project` with the source tracks named in `ids` hidden.
function withHiddenTracks(project: ProjectState, ids: string[]): ProjectState {
  return {
    ...project,
    sourceTracks: project.sourceTracks.map((sourceTrack) =>
      ids.includes(sourceTrack.id)
        ? { ...sourceTrack, hidden: true }
        : sourceTrack,
    ),
  };
}

test("the wand builds no windows onto hidden source tracks", {
  timeout: EDITOR_TEST_TIMEOUT,
}, async () => {
  // A minute of footage on each gives the wand dozens of windows to place,
  // so a hidden track would all but surely get some of them.
  const project = withMedia([
    { ...testPatternVideo("media-shown"), durationSeconds: 60 },
    { ...testPatternVideo("media-hidden"), durationSeconds: 60 },
  ]);
  const [shownTrack, hiddenTrack] = project.sourceTracks.slice(-2);
  const editor = await openWithState(
    withHiddenTracks(project, [hiddenTrack.id]),
  );

  await page.getByRole("button", { name: "Randomize arrangement" }).click();

  await expect
    .poll(() => editor.project().lanes.map((lane) => lane.name))
    .toEqual(["Layer 1", "Layer 2", "Layer 3", "Audio"]);
  const clips = editor.project().clips;
  expect(clips.length).toBeGreaterThan(20);
  expect(clips.filter((clip) => clip.sourceTrackId === hiddenTrack.id)).toEqual(
    [],
  );
  expect(clips.every((clip) => clip.sourceTrackId === shownTrack.id)).toBe(
    true,
  );
});

test("the wand keeps the arrangement when every footage track is hidden", {
  timeout: EDITOR_TEST_TIMEOUT,
}, async () => {
  const project = withMedia([testPatternVideo()]);
  const editor = await openWithState(
    withHiddenTracks(
      project,
      project.sourceTracks.map((sourceTrack) => sourceTrack.id),
    ),
  );
  const before = editor.project();

  await page.getByRole("button", { name: "Randomize arrangement" }).click();

  await expect
    .poll(() => editor.status())
    .toBe(
      "Every source track with footage is hidden. Show one before randomizing the arrangement.",
    );
  expect(editor.project().lanes).toEqual(before.lanes);
  expect(editor.project().clips).toEqual(before.clips);
});

// A one-pixel red PNG as the Media drawer adds a dropped image.
function still(): MediaItem {
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";
  return {
    id: "media-red",
    name: "red.png",
    kind: "image",
    durationSeconds: 0,
    hasAudio: false,
    hasVideo: false,
    color: "#000",
    accent: "#fff",
    previewUrl: `data:image/png;base64,${png}`,
    availability: "ready",
  };
}

// `videoSeconds` of the test pattern from the start, then the still from
// there to the end of bar 8, with no session length, so the sources set the
// end. Unless `stillOnline`, the still is offline: it has no media item.
function videoThenStill(videoSeconds: number, stillOnline: boolean) {
  const dropped = withMedia([testPatternVideo(), still()]);
  const quarterSeconds = 60 / dropped.bpm;
  const videoEndQ = videoSeconds / quarterSeconds;
  const stillEndQ = 8 * 4;
  const project: ProjectState = {
    ...dropped,
    mediaItems: dropped.mediaItems.filter(
      (item) => stillOnline || item.id !== "media-red",
    ),
    sourceSpans: dropped.sourceSpans.map((span) =>
      span.mediaId === "media-red"
        ? {
            ...span,
            startQ: videoEndQ,
            durationSeconds: (stillEndQ - videoEndQ) * quarterSeconds,
          }
        : { ...span, durationSeconds: videoSeconds },
    ),
  };
  return { project, videoEndQ, stillEndQ };
}

async function expectWandToReachStillEnd(
  setup: ReturnType<typeof videoThenStill>,
) {
  const { videoEndQ, stillEndQ } = setup;
  const editor = await openWithState(setup.project);

  await page.getByRole("button", { name: "Randomize arrangement" }).click();

  await expect
    .poll(() => editor.project().lanes.map((lane) => lane.name))
    .toEqual(["Layer 1", "Layer 2", "Layer 3", "Audio"]);
  const { bpm, clips, lanes } = editor.project();
  const layer1 = clips
    .filter((clip) => clip.laneId === lanes[0].id)
    .sort((a, b) => a.startQ - b.startQ);
  // Layer 1 runs from the start to the still's end without a gap, and the
  // still fills what the video leaves.
  expect(layer1[0]?.startQ).toBeCloseTo(0);
  for (const [index, clip] of layer1.slice(1).entries()) {
    expect(clip.startQ).toBeCloseTo(getClipEndQ(layer1[index], bpm));
  }
  const afterVideo = layer1.filter((clip) => clip.startQ >= videoEndQ - 1e-6);
  expect(afterVideo.length).toBeGreaterThan(0);
  expect(afterVideo.every((clip) => clip.mediaId === "media-red")).toBe(true);
  expect(Math.max(...layer1.map((clip) => getClipEndQ(clip, bpm)))).toBeCloseTo(
    stillEndQ,
  );
  expect(Math.max(...clips.map((clip) => getClipEndQ(clip, bpm)))).toBeCloseTo(
    stillEndQ,
  );
}

test("the wand runs on to the end of a still past the last video", {
  timeout: EDITOR_TEST_TIMEOUT,
}, async () => {
  await expectWandToReachStillEnd(videoThenStill(4, true));
});

test("the wand runs on to the end of offline media past the last video", {
  timeout: EDITOR_TEST_TIMEOUT,
}, async () => {
  await expectWandToReachStillEnd(videoThenStill(1, false));
});

// The wand rewinds the playhead and selects the first Layer 1 window, so it
// scrolls a timeline scrolled to the right back to the start, as Jump to
// timeline start does (#1890).
test("the wand scrolls the timeline back to the start", {
  timeout: EDITOR_TEST_TIMEOUT,
}, async () => {
  await renderEditor({
    project: withMedia([testPatternVideo(), song(20)]),
    reducedMotion: true,
  });
  await expect
    .poll(() => document.querySelectorAll(".source-span"))
    .toHaveLength(2);
  const scroller = document.querySelector<HTMLElement>(".timeline-scroll");
  if (!scroller) {
    throw new Error("The timeline is missing.");
  }
  const zoomIn = page.getByRole("button", { name: "Zoom in" });
  for (
    let step = 0;
    step < 8 && scroller.scrollWidth - scroller.clientWidth < 200;
    step++
  ) {
    await zoomIn.click();
  }
  scroller.scrollLeft = scroller.scrollWidth;
  await expect.poll(() => scroller.scrollLeft).toBeGreaterThan(100);

  await page.getByRole("button", { name: "Randomize arrangement" }).click();

  await expect.poll(() => scroller.scrollLeft).toBe(0);
  await expect
    .poll(() => document.querySelector(".clip-card--selected"))
    .not.toBeNull();
});
