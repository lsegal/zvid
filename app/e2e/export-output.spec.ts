import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
import { reportNoHevcEncoder } from "./encoder-support.ts";
import { readMp4, sampleCount, videoTrack } from "./mp4-boxes.ts";

// What an export contains (#1865): picture, audio timing, frame counts and
// durations, for ranges inside and past the content and at NTSC rates.
// export.spec.ts and export-dialog.spec.ts cover the dialog, file names and
// sample entries. The session is built and exported through the app's
// control surface, window.zvid; frame counts and durations come from the
// MP4's boxes, and picture and sound from the browser's own decoders.

test.describe.configure({ timeout: 120_000 });

type Session = { layers: { id: string }[] };
type SourceClip = { id: string };
type Rgb = [number, number, number];

const RED: Rgb = [255, 0, 0];
const BLUE: Rgb = [0, 0, 255];
const BLACK: Rgb = [0, 0, 0];

// 120 bpm: a beat is half a second.
const BPM = 120;
const SAMPLE_RATE = 48_000;

async function openSession(page: Page, settings: Record<string, unknown> = {}) {
  await page.goto("/");
  await page.waitForFunction(() => "zvid" in window);
  await zvid(page, "update_session", {
    bpm: BPM,
    fps: 30,
    canvasWidth: 320,
    canvasHeight: 180,
    ...settings,
  });
  const session = await zvid<Session>(page, "get_session");
  return session.layers[0].id;
}

function addFill(
  page: Page,
  layerId: string,
  startBeats: number,
  durationBeats: number,
  color: string,
) {
  return zvid(page, "add_clip", {
    kind: "fill",
    layerId,
    startBeats,
    durationBeats,
    color,
  });
}

// Red for beats 0–4 and blue for 4–8, on the given layer.
async function addRedThenBlue(page: Page, layerId: string) {
  await addFill(page, layerId, 0, 4, "#ff0000");
  await addFill(page, layerId, 4, 4, "#0000ff");
}

// A 4 s, 48 kHz stereo 16-bit WAV, as a data: URL. `sample(t)` gives the
// signal at t seconds.
function wavUrl(sample: (seconds: number) => number) {
  const frames = 4 * SAMPLE_RATE;
  const channels = 2;
  const data = Buffer.alloc(frames * channels * 2);
  for (let frame = 0; frame < frames; frame++) {
    const value = Math.round(sample(frame / SAMPLE_RATE) * 32_767);
    for (let channel = 0; channel < channels; channel++) {
      data.writeInt16LE(value, (frame * channels + channel) * 2);
    }
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(data.length, 40);
  return `data:audio/wav;base64,${Buffer.concat([header, data]).toString("base64")}`;
}

// Silent apart from a 20 ms 1 kHz click starting at exactly 1.000 s.
const CLICK_WAV = wavUrl((t) =>
  t >= 1 && t < 1.02 ? 0.9 * Math.sin(2 * Math.PI * 1000 * (t - 1)) : 0,
);
// A steady 440 Hz tone.
const TONE_WAV = wavUrl((t) => 0.5 * Math.sin(2 * Math.PI * 440 * t));

// Imports a WAV and puts it on `layerId` for beats 0–8.
async function addAudio(page: Page, layerId: string, url: string) {
  const { sourceClips } = await zvid<{ sourceClips: SourceClip[] }>(
    page,
    "import_media",
    { url, name: "signal.wav" },
  );
  await zvid(page, "add_clip", {
    kind: "media",
    layerId,
    startBeats: 0,
    durationBeats: 8,
    sourceClipId: sourceClips[0].id,
  });
}

// Exports into memory and returns the file's blob: URL. The next export
// releases it, so read it before exporting again.
async function exportUrl(page: Page, range?: [number, number]) {
  const { url } = await zvid<{ url: string }>(page, "export_video", {
    destination: "memory",
    ...(range ? { startBeats: range[0], endBeats: range[1] } : {}),
  });
  return url;
}

async function readBytes(page: Page, url: string) {
  const base64 = await page.evaluate(async (blobUrl) => {
    const bytes = new Uint8Array(await (await fetch(blobUrl)).arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
  }, url);
  return Buffer.from(base64, "base64");
}

// The MP4's frame count, frame rate and durations in seconds.
async function exportedVideo(page: Page, url: string) {
  const mp4 = readMp4(await readBytes(page, url));
  const video = videoTrack(mp4);
  const deltas = new Set(video.sampleRuns.map((run) => run.delta));
  return {
    frames: sampleCount(video),
    // A constant frame rate has a single sample duration.
    frameRate: deltas.size === 1 ? video.timescale / [...deltas][0] : null,
    duration: video.duration / video.timescale,
    movieDuration: mp4.duration / mp4.timescale,
  };
}

// The color at the center of the picture at each time, decoded by a video
// element.
function centerColors(page: Page, url: string, times: number[]) {
  return page.evaluate(
    async ({ blobUrl, seconds }) => {
      const video = document.createElement("video");
      video.muted = true;
      video.src = blobUrl;
      await new Promise((resolve, reject) => {
        video.onloadeddata = resolve;
        video.onerror = () => reject(new Error("The export does not play."));
      });
      const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Canvas 2D context is unavailable.");
      const colors: number[][] = [];
      for (const time of seconds) {
        const seeked = new Promise((resolve) => {
          video.onseeked = resolve;
        });
        video.currentTime = time;
        await seeked;
        context.drawImage(video, 0, 0);
        const pixel = context.getImageData(
          canvas.width / 2,
          canvas.height / 2,
          1,
          1,
        ).data;
        colors.push([pixel[0], pixel[1], pixel[2]]);
      }
      return colors;
    },
    { blobUrl: url, seconds: times },
  );
}

function expectColor(actual: number[], expected: Rgb) {
  for (const [index, channel] of expected.entries()) {
    expect(
      Math.abs(actual[index] - channel),
      `${actual} is not ${expected}`,
    ).toBeLessThan(48);
  }
}

// Decodes the export's audio and reports where the first sample louder
// than 0.1 is, and the RMS level over [from, to) seconds.
function decodedAudio(page: Page, url: string, span?: [number, number]) {
  return page.evaluate(
    async ({ blobUrl, rate, from, to }) => {
      const bytes = await (await fetch(blobUrl)).arrayBuffer();
      const context = new OfflineAudioContext(1, 1, rate);
      const audio = await context.decodeAudioData(bytes);
      const samples = audio.getChannelData(0);
      const first = samples.findIndex((sample) => Math.abs(sample) > 0.1);
      let total = 0;
      const start = Math.round(from * audio.sampleRate);
      const end = Math.min(samples.length, Math.round(to * audio.sampleRate));
      for (let index = start; index < end; index++) {
        total += samples[index] * samples[index];
      }
      return {
        onset: first < 0 ? null : first / audio.sampleRate,
        duration: audio.duration,
        rms: end > start ? Math.sqrt(total / (end - start)) : null,
      };
    },
    {
      blobUrl: url,
      rate: SAMPLE_RATE,
      from: span?.[0] ?? 0,
      to: span?.[1] ?? 0,
    },
  );
}

async function hasAacEncoder(page: Page) {
  return page.evaluate(
    async (sampleRate) =>
      (
        await AudioEncoder.isConfigSupported({
          codec: "mp4a.40.2",
          sampleRate,
          numberOfChannels: 2,
          bitrate: 128_000,
        })
      ).supported === true,
    SAMPLE_RATE,
  );
}

// Exports the click session and checks the click lands at 1.000 s in a full
// export and at 0.500 s in a range starting at beat 1. Returns the range
// export's URL and decoded duration.
async function expectClickOnTime(page: Page) {
  const full = await decodedAudio(page, await exportUrl(page));
  expect(full.onset).not.toBeNull();
  expect(Math.abs((full.onset ?? 0) - 1)).toBeLessThan(0.001);

  const rangeUrl = await exportUrl(page, [1, 5]);
  const range = await decodedAudio(page, rangeUrl);
  expect(range.onset).not.toBeNull();
  expect(Math.abs((range.onset ?? 0) - 0.5)).toBeLessThan(0.001);
  return { rangeUrl, rangeDuration: range.duration };
}

test("a WebM export keeps a click on time, in full and in a range", async ({
  page,
}) => {
  const layerId = await openSession(page, { videoCodec: "vp9" });
  await addAudio(page, layerId, CLICK_WAV);
  await expectClickOnTime(page);
});

test("an MP4 export keeps a click on time, in full and in a range", async ({
  page,
}) => {
  const layerId = await openSession(page);
  // Chromium builds without proprietary codecs, like Playwright's on Linux,
  // have no AAC encoder, so they can't write audible MP4s.
  test.skip(!(await hasAacEncoder(page)), "This browser has no AAC encoder.");
  await addAudio(page, layerId, CLICK_WAV);
  const { rangeUrl, rangeDuration } = await expectClickOnTime(page);

  // The audio edit skips the AAC encoder's delay, and the audio still lasts
  // as long as the range: 4 beats, 2 s (#1864).
  const audio = readMp4(await readBytes(page, rangeUrl)).tracks.find(
    (track) => track.handler === "soun",
  );
  expect(audio?.editMediaTime).toBeGreaterThan(0);
  expect(Math.abs(rangeDuration - 2)).toBeLessThan(0.001);
});

test("a range export shows the range's content", async ({ page }) => {
  const layerId = await openSession(page);
  await addRedThenBlue(page, layerId);

  // Beats 3–5 are 1.5–2.5 s: red until 2 s, then blue.
  const url = await exportUrl(page, [3, 5]);
  const [red, blue] = await centerColors(page, url, [0.2, 0.8]);
  expectColor(red, RED);
  expectColor(blue, BLUE);
  const video = await exportedVideo(page, url);
  expect(video.frames).toBe(30);
  expect(video.duration).toBeCloseTo(1, 3);
});

test("a range whose Out is past the content ends in black and silence", async ({
  page,
}) => {
  const layerId = await openSession(page);
  await addRedThenBlue(page, layerId);

  // Beats 6–12 are 3–6 s, and the content ends at 4 s.
  let url = await exportUrl(page, [6, 12]);
  const [blue, black] = await centerColors(page, url, [0.5, 2.5]);
  expectColor(blue, BLUE);
  expectColor(black, BLACK);
  const video = await exportedVideo(page, url);
  expect(video.frames).toBe(90);
  expect(video.duration).toBeCloseTo(3, 3);

  // With a tone under the picture, the sound stops where the content does.
  // WebM, since not every browser can write audible MP4s.
  const audioLayer = await zvid<{ id: string }>(page, "add_layer", {});
  await addAudio(page, audioLayer.id, TONE_WAV);
  await zvid(page, "update_session", { videoCodec: "vp9" });
  url = await exportUrl(page, [6, 12]);
  const before = await decodedAudio(page, url, [0.2, 0.8]);
  const after = await decodedAudio(page, url, [1.5, 3]);
  expect(before.rms).toBeGreaterThan(0.1);
  expect(after.rms).toBeLessThan(0.001);
});

test("a range shorter than a frame or past the content still exports frames", async ({
  page,
}) => {
  const layerId = await openSession(page);
  await addRedThenBlue(page, layerId);

  const sliver = await exportedVideo(page, await exportUrl(page, [1, 1.01]));
  expect(sliver.frames).toBe(1);

  // Beats 100–101 are half a second after the content ends.
  const url = await exportUrl(page, [100, 101]);
  const [black] = await centerColors(page, url, [0.25]);
  expectColor(black, BLACK);
  expect((await exportedVideo(page, url)).frames).toBe(15);
});

test("a hidden layer isn't in the export", async ({ page }) => {
  const layerId = await openSession(page);
  await addFill(page, layerId, 0, 8, "#ff0000");
  const top = await zvid<{ id: string }>(page, "add_layer", { index: 0 });
  await addFill(page, top.id, 0, 8, "#00ff00");
  await zvid(page, "update_layer", { layerId: top.id, hidden: true });

  const [color] = await centerColors(page, await exportUrl(page), [2]);
  expectColor(color, RED);
});

const FRAME_RATES = [
  { fps: 24_000 / 1001, frames: 96, duration: 4.004 },
  { fps: 30_000 / 1001, frames: 120, duration: 4.004 },
  { fps: 60_000 / 1001, frames: 240, duration: 4.004 },
  { fps: 25, frames: 100, duration: 4 },
];

for (const rate of FRAME_RATES) {
  test(`an 8-beat session at ${rate.fps.toFixed(3)} fps exports ${rate.frames} frames`, async ({
    page,
  }) => {
    const layerId = await openSession(page, { fps: rate.fps });
    await addRedThenBlue(page, layerId);

    const video = await exportedVideo(page, await exportUrl(page));
    expect(video.frames).toBe(rate.frames);
    expect(video.frameRate).not.toBeNull();
    expect(Math.abs((video.frameRate ?? 0) - rate.fps)).toBeLessThan(0.001);
    expect(Math.abs(video.duration - rate.duration)).toBeLessThan(0.001);
    expect(Math.abs(video.movieDuration - rate.duration)).toBeLessThan(0.001);
  });
}

test("an empty session has nothing to export", async ({ page }) => {
  await openSession(page);
  await expect(exportUrl(page)).rejects.toThrow(
    "The session has nothing to export.",
  );
});

test("a codec the device can't encode fails and suggests Auto", async ({
  page,
}) => {
  await reportNoHevcEncoder(page);
  const layerId = await openSession(page, { videoCodec: "hevc" });
  await addFill(page, layerId, 0, 8, "#ff0000");
  await expect(exportUrl(page)).rejects.toThrow(
    "HEVC encoding at 320×180 is not supported on this device. Choose Auto in Session Settings",
  );
});
