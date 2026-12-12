import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

// Playwright, not a component test: it runs real web exports and reads the
// encoded files.

// Returns the payload of the first `type` box in data[start, end).
function findBox(
  data: Buffer,
  start: number,
  end: number,
  type: string,
): { start: number; end: number } | null {
  let offset = start;
  while (offset + 8 <= end) {
    // A 32-bit size of 1 means a 64-bit size follows the type.
    const extended = data.readUInt32BE(offset) === 1;
    const header = extended ? 16 : 8;
    const size = extended
      ? Number(data.readBigUInt64BE(offset + 8))
      : data.readUInt32BE(offset);
    if (size < header || offset + size > end) return null;
    if (data.toString("latin1", offset + 4, offset + 8) === type)
      return { start: offset + header, end: offset + size };
    offset += size;
  }
  return null;
}

// Reads moov/udta/meta/ilst/covr/data, the iTunes-style cover art that file
// browsers show as the thumbnail.
function readCoverArt(mp4: Buffer): { dataType: number; image: Buffer } {
  let box = { start: 0, end: mp4.length };
  for (const type of ["moov", "udta", "meta", "ilst", "covr", "data"]) {
    const next = findBox(mp4, box.start, box.end, type);
    if (!next) throw new Error(`MP4 has no ${type} box on the cover path`);
    // meta is a full box: skip its version and flags.
    box = type === "meta" ? { ...next, start: next.start + 4 } : next;
  }
  return {
    dataType: mp4.readUInt32BE(box.start),
    // data payload: type indicator (4 bytes), locale (4 bytes), image.
    image: mp4.subarray(box.start + 8, box.end),
  };
}

test("the web export embeds a JPEG thumbnail of the output", async ({
  page,
}) => {
  await page.goto("/export-smoke.html");
  const download = page.waitForEvent("download", { timeout: 120_000 });
  await page.click("#video");
  const mp4 = await readFile(await (await download).path());
  await expect(page.locator("#status")).toContainText(
    "Saved smoke-video-only.mp4",
  );

  const cover = readCoverArt(mp4);
  expect(cover.dataType).toBe(13); // JPEG
  expect([...cover.image.subarray(0, 2)]).toEqual([0xff, 0xd8]);

  // The smoke page renders 320x180 frames: a blue background with the frame
  // number in white.
  const picture = await page.evaluate(
    async (bytes) => {
      const bitmap = await createImageBitmap(
        new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }),
      );
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas 2D context is unavailable.");
      context.drawImage(bitmap, 0, 0);
      return {
        width: bitmap.width,
        height: bitmap.height,
        corner: [...context.getImageData(4, 4, 1, 1).data.slice(0, 3)],
      };
    },
    [...cover.image],
  );
  expect(picture.width).toBe(320);
  expect(picture.height).toBe(180);
  const [red, green, blue] = picture.corner;
  expect(Math.abs(red - 0x24)).toBeLessThan(16);
  expect(Math.abs(green - 0x50)).toBeLessThan(16);
  expect(Math.abs(blue - 0x78)).toBeLessThan(16);
});

// The sample entry type (e.g. "avc1", "mp4a") and, for audio, the sample
// rate of each track, from moov/trak/mdia/minf/stbl/stsd.
function readSampleEntries(mp4: Buffer) {
  const moov = findBox(mp4, 0, mp4.length, "moov");
  if (!moov) throw new Error("MP4 has no moov box");
  const entries: { type: string; sampleRate?: number }[] = [];
  let offset = moov.start;
  for (;;) {
    const trak = findBox(mp4, offset, moov.end, "trak");
    if (!trak) return entries;
    let box = trak;
    for (const type of ["mdia", "minf", "stbl", "stsd"]) {
      const next = findBox(mp4, box.start, box.end, type);
      if (!next) throw new Error(`MP4 track has no ${type} box`);
      box = next;
    }
    // stsd: version and flags, entry count, then the first sample entry.
    const entry = box.start + 8;
    const type = mp4.toString("latin1", entry + 4, entry + 8);
    entries.push(
      type === "mp4a"
        ? // AudioSampleEntry: 16.16 fixed-point rate after 24 bytes.
          { type, sampleRate: mp4.readUInt32BE(entry + 8 + 24) >>> 16 }
        : { type },
    );
    offset = trak.end;
  }
}

test("the web export uses the Session Settings codec and bitrate", async ({
  page,
}) => {
  await page.goto("/export-smoke.html?codec=h264&mbps=2");
  const download = page.waitForEvent("download", { timeout: 120_000 });
  await page.click("#video");
  // Wait on the status so a failed export reports its error.
  await expect(page.locator("#status")).toContainText(
    "Saved smoke-video-only.mp4",
    { timeout: 120_000 },
  );
  await expect(page.locator("#status")).toContainText(
    "320×180 · 24 fps · H.264 · 2 Mbps",
  );
  const mp4 = await readFile(await (await download).path());
  expect(readSampleEntries(mp4)).toEqual([{ type: "avc1" }]);
});

test("the web export uses the Session Settings audio sample rate", async ({
  page,
}) => {
  await page.goto("/export-smoke.html?audioKbps=128&sampleRate=44100");
  // Chromium builds without proprietary codecs, like Playwright's on Linux,
  // have no AAC encoder; the web export can't write audio there at all.
  test.skip(
    !(await page.evaluate(
      async () =>
        (
          await AudioEncoder.isConfigSupported({
            codec: "mp4a.40.2",
            sampleRate: 44_100,
            numberOfChannels: 1,
            bitrate: 128_000,
          })
        ).supported,
    )),
    "This browser has no AAC encoder.",
  );
  const download = page.waitForEvent("download", { timeout: 120_000 });
  await page.click("#audio");
  await expect(page.locator("#status")).toContainText(
    "Saved smoke-audible.mp4",
    { timeout: 120_000 },
  );
  const mp4 = await readFile(await (await download).path());
  expect(readSampleEntries(mp4)[1]).toEqual({
    type: "mp4a",
    sampleRate: 44_100,
  });

  // The smoke page mixes its tone (peak 12000 / 32767) on two clips at
  // −6 dB each, so the decoded audio peaks at their sum.
  const decodedPeak = await page.evaluate(
    async (bytes) => {
      const context = new OfflineAudioContext(1, 1, 44_100);
      const audio = await context.decodeAudioData(new Uint8Array(bytes).buffer);
      const samples = audio.getChannelData(0);
      // Skips the encoder's priming and the fade at the ends.
      let peak = 0;
      for (
        let index = Math.round(audio.length * 0.25);
        index < Math.round(audio.length * 0.75);
        index++
      ) {
        peak = Math.max(peak, Math.abs(samples[index]));
      }
      return peak;
    },
    [...mp4],
  );
  const expectedPeak = (12_000 / 32_767) * 2 * 10 ** (-6 / 20);
  expect(Math.abs(decodedPeak - expectedPeak)).toBeLessThan(0.03);
});

test("an unsupported Session Settings codec fails early and suggests Auto", async ({
  page,
}) => {
  // Report no HEVC encoder, whatever the machine has.
  await page.addInitScript(() => {
    const isConfigSupported = VideoEncoder.isConfigSupported.bind(VideoEncoder);
    VideoEncoder.isConfigSupported = async (config) =>
      /^(hev|hvc)1/.test(config.codec)
        ? { supported: false, config }
        : isConfigSupported(config);
  });
  await page.goto("/export-smoke.html?codec=hevc");
  await page.click("#video");
  await expect(page.locator("#status")).toContainText(
    "HEVC encoding at 320×180 is not supported on this device. Choose Auto in Session Settings",
  );
});

// The audio track's edit: where its media starts (media_time, in the track's
// timescale) and how long it plays (in seconds), from moov/trak/edts/elst.
function readAudioEdit(mp4: Buffer) {
  const moov = findBox(mp4, 0, mp4.length, "moov");
  if (!moov) throw new Error("MP4 has no moov box");
  const mvhd = findBox(mp4, moov.start, moov.end, "mvhd");
  if (!mvhd) throw new Error("MP4 has no mvhd box");
  // mvhd: version and flags, then times and the timescale.
  const movieTimescale = mp4.readUInt32BE(
    mvhd.start + (mp4[mvhd.start] === 1 ? 20 : 12),
  );
  let offset = moov.start;
  for (;;) {
    const trak = findBox(mp4, offset, moov.end, "trak");
    if (!trak) throw new Error("MP4 has no audio track");
    offset = trak.end;
    const mdia = findBox(mp4, trak.start, trak.end, "mdia");
    const hdlr = mdia && findBox(mp4, mdia.start, mdia.end, "hdlr");
    if (
      !hdlr ||
      mp4.toString("latin1", hdlr.start + 8, hdlr.start + 12) !== "soun"
    )
      continue;
    const edts = findBox(mp4, trak.start, trak.end, "edts");
    const elst = edts && findBox(mp4, edts.start, edts.end, "elst");
    if (!elst) throw new Error("MP4 audio track has no edit list");
    // elst: version and flags, entry count, then the first entry.
    const wide = mp4[elst.start] === 1;
    const entry = elst.start + 8;
    return wide
      ? {
          mediaTime: Number(mp4.readBigInt64BE(entry + 8)),
          seconds: Number(mp4.readBigUInt64BE(entry)) / movieTimescale,
        }
      : {
          mediaTime: mp4.readInt32BE(entry + 4),
          seconds: mp4.readUInt32BE(entry) / movieTimescale,
        };
  }
}

// Exports the smoke page's click, which is at exactly 1 s of its source,
// and returns the export and where the click starts in its decoded audio.
async function exportClick(page: Page, query: string, filename: string) {
  await page.goto(`/export-smoke.html?click=1&${query}`);
  const download = page.waitForEvent("download", { timeout: 120_000 });
  await page.click("#audio");
  await expect(page.locator("#status")).toContainText(`Saved ${filename}`, {
    timeout: 120_000,
  });
  const file = await readFile(await (await download).path());
  const decoded = await page.evaluate(
    async (bytes) => {
      const context = new OfflineAudioContext(1, 1, 48_000);
      const audio = await context.decodeAudioData(new Uint8Array(bytes).buffer);
      const samples = audio.getChannelData(0);
      const onset = samples.findIndex((sample) => Math.abs(sample) > 0.05);
      return {
        onsetSeconds: onset / audio.sampleRate,
        seconds: audio.length / audio.sampleRate,
      };
    },
    [...file],
  );
  return { file, ...decoded };
}

async function hasAacEncoder(page: Page) {
  await page.goto("/export-smoke.html");
  return page.evaluate(
    async () =>
      (
        await AudioEncoder.isConfigSupported({
          codec: "mp4a.40.2",
          sampleRate: 48_000,
          numberOfChannels: 2,
          bitrate: 128_000,
        })
      ).supported,
  );
}

// The export's audio lines up with its picture: the AAC encoder's delay is
// trimmed through the MP4's edit list, and the audio lasts as long as the
// video (#1864).
for (const { name, query, filename, container } of [
  {
    name: "an MP4",
    query: "codec=h264",
    filename: "smoke-audible.mp4",
    container: "mp4",
  },
  {
    name: "a WebM",
    query: "codec=vp9",
    filename: "smoke-audible.webm",
    container: "webm",
  },
]) {
  for (const start of [0, 0.5]) {
    test(`${name} export's audio starts on time from ${start} s`, async ({
      page,
    }) => {
      if (container === "mp4")
        test.skip(
          !(await hasAacEncoder(page)),
          "This browser has no AAC encoder.",
        );
      const exported = await exportClick(
        page,
        `${query}&start=${start}`,
        filename,
      );
      expect(Math.abs(exported.onsetSeconds - (1 - start))).toBeLessThanOrEqual(
        0.001,
      );
      if (container === "mp4") {
        const edit = readAudioEdit(exported.file);
        // The edit skips the encoder's priming and plays the 2 s range.
        expect(edit.mediaTime).toBeGreaterThan(0);
        expect(Math.abs(edit.seconds - 2)).toBeLessThan(0.001);
      }
      expect(Math.abs(exported.seconds - 2)).toBeLessThan(0.025);
    });
  }
}
