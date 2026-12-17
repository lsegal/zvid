// The zvid MIDI sample's media and where its files live (see
// build-midi-sample.mjs).

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const SAMPLE_VERSION = "midi-v1";
export const MEDIA_DIR = resolve(APP, "public/samples", SAMPLE_VERSION);
export const SESSION_FILE = resolve(APP, "src/sample/zvid-midi.project.json");
export const MANIFEST_FILE = resolve(
  APP,
  "src/sample/midi-manifest.generated.ts",
);

export const samplePath = (name) => `zvid-sample://${SAMPLE_VERSION}/${name}`;

const LOTTIE_CREDIT = (title, issue) =>
  `"${title}" from LottieFiles (lottiefiles.com), free under the Lottie ` +
  `Simple License; supplied for this sample in issue #${issue}.`;
const ICON_CREDIT = "The zvid logo, zvid's own artwork.";

// The sample's media: `source` is the file's name in the .zvd, `file` its
// name here. Bump SAMPLE_VERSION whenever a file's bytes change.
export const MEDIA = [
  {
    key: "forest",
    source: "forest-morning.lottie",
    file: "forest-morning.lottie",
    mediaType: "application/zip",
    credit: LOTTIE_CREDIT("Forest Morning", 1415),
  },
  {
    key: "dots",
    source: "gradient-dots.lottie",
    file: "gradient-dots.lottie",
    mediaType: "application/zip",
    credit: LOTTIE_CREDIT("Gradient Dots Background", 1415),
  },
  {
    key: "sky",
    source: "Background Full Screen.lottie",
    file: "background-full-screen.lottie",
    mediaType: "application/zip",
    credit: LOTTIE_CREDIT("Background Full Screen", 1435),
  },
  {
    key: "train",
    source: "Background Full Screen-Train.lottie",
    file: "background-full-screen-train.lottie",
    mediaType: "application/zip",
    credit: LOTTIE_CREDIT("Background Full Screen (Train)", 1435),
  },
  {
    key: "zvid-logo",
    source: "zvid-logo.svg",
    file: "zvid-logo.svg",
    mediaType: "image/svg+xml",
    credit: ICON_CREDIT,
  },
];
