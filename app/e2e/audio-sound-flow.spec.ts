import { expect, type Page, test } from "@playwright/test";
import { zvid } from "./control-surface.ts";

// The Audio guide's "How sound flows" rules (#2325), checked on exported
// sound: which clips are heard (layer clips or source tracks), what hiding a
// layer and its FX switch do, the source stacks a layer clip inherits, that
// muting a layer clip doesn't hand the sound back to the source tracks, and
// that the master limiter catches a hot mix. Two source tracks hold a
// 440 Hz and a 660 Hz tone, and each tone's level in quarter-second windows
// (half a beat at 120 BPM) says what played when. An export with nothing
// that can sound has no audio stream at all (see "Audio in exports"), so
// those cases assert that rather than silence.

test.describe.configure({ timeout: 180_000 });

type SourceClip = { id: string; sourceTrackId: string };
type Layer = { id: string };
type Effect = { id: string };
type Levels = { low: number[]; high: number[]; peak: number[] };

const BPM = 120;
const SAMPLE_RATE = 48_000;
const LOW_HZ = 440;
const HIGH_HZ = 660;
// Both WAVs and the export are 4 seconds: 8 beats, 16 windows.
const SECONDS = 4;
const EXPORT_BEATS = 8;
const WINDOW_SECONDS = 0.25;
const WINDOWS = SECONDS / WINDOW_SECONDS;
const TONE = 0.4;
// A tone's window is near TONE when it plays; a silent one is far below it.
// Opus leaves faint artifacts, so silence is not zero.
const QUIET = 0.01;

// A steady sine tone as a stereo 16-bit WAV data: URL.
function toneWav(hz: number, amplitude: number) {
  const frames = SECONDS * SAMPLE_RATE;
  const data = Buffer.alloc(frames * 4);
  for (let frame = 0; frame < frames; frame++) {
    const value = Math.round(
      amplitude * Math.sin((2 * Math.PI * hz * frame) / SAMPLE_RATE) * 32_767,
    );
    data.writeInt16LE(value, frame * 4);
    data.writeInt16LE(value, frame * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(data.length, 40);
  return `data:audio/wav;base64,${Buffer.concat([header, data]).toString("base64")}`;
}

async function importTone(page: Page, hz: number, amplitude: number) {
  const { sourceClips } = await zvid<{ sourceClips: SourceClip[] }>(
    page,
    "import_media",
    { url: toneWav(hz, amplitude), name: `${hz}hz.wav` },
  );
  return sourceClips[0];
}

// A new session with the two tones on their own source tracks and a fill on
// Layer 1, which gives the export a picture and has no sound of its own.
async function openSession(page: Page, amplitude = TONE) {
  await page.goto("/");
  await page.waitForFunction(() => "zvid" in window);
  await zvid(page, "update_session", { bpm: BPM, fps: 10 });
  const low = await importTone(page, LOW_HZ, amplitude);
  const high = await importTone(page, HIGH_HZ, amplitude);
  // Importing media sets the canvas from it. Only the sound matters, so a
  // tiny 10 fps picture keeps each export quick. VP8 exports Opus sound;
  // MP4's AAC encoder is missing from Linux Chromium.
  await zvid(page, "update_session", {
    canvasWidth: 64,
    canvasHeight: 36,
    videoCodec: "vp8",
  });
  const { layers } = await zvid<{ layers: Layer[] }>(page, "get_session");
  await zvid(page, "add_clip", {
    kind: "fill",
    layerId: layers[0].id,
    startBeats: 0,
    durationBeats: EXPORT_BEATS,
    color: "#336699",
  });
  return { low, high };
}

// Puts beats 0–2 of the 660 Hz source on a new layer of its own.
async function addLayerClip(page: Page, high: SourceClip) {
  const layer = await zvid<Layer>(page, "add_layer", { name: "Sound" });
  const { clip } = await zvid<{ clip: { id: string } }>(page, "add_clip", {
    kind: "media",
    layerId: layer.id,
    startBeats: 0,
    durationBeats: 2,
    sourceClipId: high.id,
  });
  return { layerId: layer.id, clipId: clip.id };
}

async function addGain(
  page: Page,
  target: "global" | "clip" | "source-track" | "source-clip",
  targetId: string | undefined,
  parameters: { Gain?: number; Mute?: number },
) {
  const effect = await zvid<Effect>(page, "add_effect", {
    effectName: "Gain",
    target,
    ...(targetId === undefined ? {} : { targetId }),
  });
  for (const [key, value] of Object.entries(parameters)) {
    await zvid(page, "set_effect_parameter", {
      effectId: effect.id,
      key,
      value,
    });
  }
  return effect;
}

// Exports beats 0–8 into memory and measures each window's 440 Hz and
// 660 Hz amplitude (Goertzel, scaled so a sine of amplitude A reads A) and
// peak, mixed to mono. Null when the export has no audio stream.
async function exportLevels(page: Page): Promise<Levels | null> {
  const { url } = await zvid<{ url: string }>(page, "export_video", {
    destination: "memory",
    startBeats: 0,
    endBeats: EXPORT_BEATS,
  });
  return page.evaluate(
    async ({ blobUrl, rate, windowSeconds, windows, lowHz, highHz }) => {
      const bytes = await (await fetch(blobUrl)).arrayBuffer();
      const context = new OfflineAudioContext(1, 1, rate);
      let audio: AudioBuffer;
      try {
        audio = await context.decodeAudioData(bytes);
      } catch {
        return null;
      }
      const mixed = new Float64Array(audio.length);
      for (let channel = 0; channel < audio.numberOfChannels; channel++) {
        const samples = audio.getChannelData(channel);
        for (let index = 0; index < samples.length; index++) {
          mixed[index] += samples[index] / audio.numberOfChannels;
        }
      }
      const size = Math.round(windowSeconds * audio.sampleRate);
      const amplitude = (start: number, hz: number) => {
        const end = Math.min(mixed.length, start + size);
        const coefficient = 2 * Math.cos((2 * Math.PI * hz) / audio.sampleRate);
        let previous = 0;
        let beforePrevious = 0;
        for (let index = start; index < end; index++) {
          const next = mixed[index] + coefficient * previous - beforePrevious;
          beforePrevious = previous;
          previous = next;
        }
        const power =
          previous * previous +
          beforePrevious * beforePrevious -
          coefficient * previous * beforePrevious;
        return (2 * Math.sqrt(Math.max(0, power))) / Math.max(1, end - start);
      };
      const levels = { low: [], high: [], peak: [] } as {
        low: number[];
        high: number[];
        peak: number[];
      };
      for (let window = 0; window < windows; window++) {
        const start = window * size;
        levels.low.push(amplitude(start, lowHz));
        levels.high.push(amplitude(start, highHz));
        let peak = 0;
        for (let index = start; index < start + size; index++) {
          peak = Math.max(peak, Math.abs(mixed[index] ?? 0));
        }
        levels.peak.push(peak);
      }
      return levels;
    },
    {
      blobUrl: url,
      rate: SAMPLE_RATE,
      windowSeconds: WINDOW_SECONDS,
      windows: WINDOWS,
      lowHz: LOW_HZ,
      highHz: HIGH_HZ,
    },
  );
}

async function exportWithSound(page: Page) {
  const levels = await exportLevels(page);
  expect(levels, "the export has an audio stream").not.toBeNull();
  return levels as Levels;
}

async function expectNoAudioStream(page: Page) {
  expect(await exportLevels(page)).toBeNull();
}

// Windows 1–2 lie inside the layer clip's beats 0–2 (0–1 s) and windows
// 6–15 after it, clear of the encoder's ramps at either edge.
const DURING = [1, 2];
const AFTER = Array.from({ length: 10 }, (_, index) => index + 6);

function pick(levels: number[], windows: number[]) {
  return windows.map((window) => levels[window]);
}

function expectNear(values: number[], expected: number) {
  for (const value of values) {
    expect(value).toBeGreaterThan(expected * 0.8);
    expect(value).toBeLessThan(expected * 1.2);
  }
}

function expectQuiet(values: number[]) {
  expect(Math.max(...values)).toBeLessThan(QUIET);
}

let pageErrors: Error[];

test.beforeEach(({ page }) => {
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error));
});

test.afterEach(() => {
  expect(pageErrors).toEqual([]);
});

test("with no layer clips, every source track sounds at its own level", async ({
  page,
}) => {
  await openSession(page);
  const levels = await exportWithSound(page);
  const whole = Array.from({ length: WINDOWS - 2 }, (_, index) => index + 1);
  expectNear(pick(levels.low, whole), TONE);
  expectNear(pick(levels.high, whole), TONE);
});

test("a layer clip with sound silences every source track for the whole export, hidden or not", async ({
  page,
}) => {
  const { high } = await openSession(page);
  const { layerId } = await addLayerClip(page, high);

  const shown = await exportWithSound(page);
  // Only the layer clip's 660 Hz plays, for its own length.
  expectNear(pick(shown.high, DURING), TONE);
  expectQuiet(pick(shown.high, AFTER));
  // The 440 Hz source track is silent throughout, after the clip included.
  expectQuiet(shown.low);

  // Hiding the layer hides its picture, not its sound.
  await zvid(page, "update_layer", { layerId, hidden: true });
  const hidden = await exportWithSound(page);
  for (const key of ["low", "high"] as const) {
    hidden[key].forEach((level, window) => {
      expect(Math.abs(level - shown[key][window])).toBeLessThan(0.005);
    });
  }

  // Turning the layer's FX off silences its clips, and the source tracks
  // stay silent, so nothing can sound.
  await zvid(page, "update_layer", { layerId, fxEnabled: false });
  await expectNoAudioStream(page);
});

test("a layer clip inherits its source clip's and source track's Gain", async ({
  page,
}) => {
  const { high } = await openSession(page);
  await addLayerClip(page, high);
  const before = await exportWithSound(page);

  // −20 dB on the source clip makes the layer clip a tenth as loud.
  const clipGain = await addGain(page, "source-clip", high.id, { Gain: -20 });
  const quieter = await exportWithSound(page);
  for (const window of DURING) {
    const ratio = quieter.high[window] / before.high[window];
    expect(ratio).toBeGreaterThan(0.08);
    expect(ratio).toBeLessThan(0.125);
  }
  expectQuiet(quieter.low);

  // Muting the source track silences the layer clip, and the other source
  // track doesn't take over.
  await zvid(page, "set_effect_parameter", {
    effectId: clipGain.id,
    key: "Gain",
    value: 0,
  });
  await addGain(page, "source-track", high.sourceTrackId, { Mute: 1 });
  await expectNoAudioStream(page);
});

test("muting a layer clip's own Gain doesn't hand the sound back to the source tracks", async ({
  page,
}) => {
  const { high } = await openSession(page);
  const { clipId } = await addLayerClip(page, high);
  await addGain(page, "clip", clipId, { Mute: 1 });
  await expectNoAudioStream(page);
});

test("the master limiter holds a mix pushed to about +15 dBFS under full scale", async ({
  page,
}) => {
  // Two 0.95 tones sum to about 1.9, and +10 dB on Global makes about 6.
  await openSession(page, 0.95);
  await addGain(page, "global", undefined, { Gain: 10 });
  const levels = await exportWithSound(page);
  const inner = levels.peak.slice(1, -1);
  // Loud throughout, and never far past full scale.
  expect(Math.min(...inner)).toBeGreaterThan(0.5);
  expect(Math.max(...levels.peak)).toBeLessThan(1.1);
});
