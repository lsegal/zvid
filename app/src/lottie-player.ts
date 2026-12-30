// Draws a Lottie animation's frames with lottie-web's canvas renderer. The
// player draws into one working canvas and each frame is copied out into
// its own, so a texture holding an older frame is never redrawn in place.
// The player library loads on first use.

import type { AnimationItem } from "lottie-web";
import {
  isDotLottieName,
  type LottieFile,
  readDotLottie,
} from "./dotlottie.ts";
import { type LottieData, lottieFrameCount, parseLottie } from "./lottie.ts";

// Drawn frames kept per animation, least recently used dropped first.
const KEPT_FRAMES = 8;

// The shortest long edge, in pixels, frames are drawn at. Animations are
// mostly vector shapes, so a small one draws sharp at this size rather than
// being stretched from its own.
const MIN_DRAWN_EDGE = 1920;

// The longest edge, in pixels, frames are drawn at. A larger animation is
// drawn scaled down: past the GPU's texture limit its frames would draw
// nothing (#2439), and each kept frame is a canvas of this size. Image
// uploads scale frames further on GPUs whose limit is smaller.
export const MAX_DRAWN_EDGE = 4096;

// How much an animation `width` × `height` is scaled to draw its frames.
export function lottieDrawScale(width: number, height: number) {
  const edge = Math.max(width, height, 1);
  return Math.min(Math.max(1, MIN_DRAWN_EDGE / edge), MAX_DRAWN_EDGE / edge);
}

export type LottiePlayer = {
  data: LottieData;
  width: number;
  height: number;
  /** The canvas showing frame `index`, drawn now unless it is kept. */
  frame(index: number): HTMLCanvasElement;
};

function waitForLoad(animation: AnimationItem) {
  return new Promise<void>((resolve, reject) => {
    if (animation.isLoaded) {
      resolve();
      return;
    }
    animation.addEventListener("DOMLoaded", () => resolve());
    animation.addEventListener("data_failed", () =>
      reject(new Error("The Lottie animation failed to load.")),
    );
  });
}

// The Lottie animation in the file `name` at `url`, or why it holds none.
async function readLottie(url: string, name: string): Promise<LottieFile> {
  const response = await fetch(url);
  if (isDotLottieName(name)) {
    return readDotLottie(new Uint8Array(await response.arrayBuffer()));
  }
  const data = parseLottie(await response.text());
  return data ? { data } : { error: "Not a Lottie animation" };
}

// The part of lottie-web's canvas player this module uses.
export type LottieWeb = {
  loadAnimation(params: {
    renderer: "canvas";
    animationData: LottieData;
    autoplay: boolean;
    loop: boolean;
    rendererSettings: {
      context: CanvasRenderingContext2D;
      clearCanvas: boolean;
      dpr: number;
    };
  }): AnimationItem;
};

const loadLottieWeb = () =>
  import("lottie-web/build/player/lottie_light_canvas").then(
    (module) => module.default as LottieWeb,
  );

/**
 * A player for the Lottie animation in the file `name` at `url`. It throws
 * the reason when the file holds none. `loadPlayer` loads lottie-web, and
 * is only replaced by tests.
 */
export async function openLottie(
  url: string,
  name: string,
  loadPlayer: () => Promise<LottieWeb> = loadLottieWeb,
): Promise<LottiePlayer> {
  const file = await readLottie(url, name);
  if ("error" in file) {
    throw new Error(file.error);
  }
  const { data } = file;
  const lottie = await loadPlayer();
  const width = Math.round(data.w);
  const height = Math.round(data.h);
  const scale = lottieDrawScale(width, height);
  const work = document.createElement("canvas");
  work.width = Math.max(1, Math.round(width * scale));
  work.height = Math.max(1, Math.round(height * scale));
  const context = work.getContext("2d");
  if (!context) {
    throw new Error("2D canvas is unavailable");
  }
  const animation = lottie.loadAnimation({
    renderer: "canvas",
    animationData: data,
    autoplay: false,
    loop: false,
    rendererSettings: { context, clearCanvas: true, dpr: 1 },
  });
  await waitForLoad(animation);
  const frames = new Map<number, HTMLCanvasElement>();
  const count = lottieFrameCount(data);
  return {
    data,
    width,
    height,
    frame(index) {
      const at = Math.min(Math.max(0, Math.floor(index)), count - 1);
      const kept = frames.get(at);
      if (kept) {
        frames.delete(at);
        frames.set(at, kept);
        return kept;
      }
      animation.goToAndStop(at, true);
      const canvas = document.createElement("canvas");
      canvas.width = work.width;
      canvas.height = work.height;
      canvas.getContext("2d")?.drawImage(work, 0, 0);
      frames.set(at, canvas);
      for (const oldIndex of frames.keys()) {
        if (frames.size <= KEPT_FRAMES) {
          break;
        }
        frames.delete(oldIndex);
      }
      return canvas;
    },
  };
}

// A canvas with no size encodes as "data:,".
const PNG_DATA_URL_PREFIX = "data:image/png;base64,";

/**
 * A PNG of `player`'s frame `index`, as an object URL. It throws when the
 * canvas yields no image, e.g. when it has no size.
 *
 * The PNG is encoded synchronously: Chromium's `toBlob` and `convertToBlob`
 * wait for the page to go idle, up to a second each, which a busy page
 * (playback, or a headless Linux browser) never does (#1496).
 */
export async function lottieFrameUrl(player: LottiePlayer, index: number) {
  const dataUrl = player.frame(index).toDataURL("image/png");
  if (!dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    throw new Error("The Lottie frame could not be captured.");
  }
  const bytes = Uint8Array.from(
    atob(dataUrl.slice(PNG_DATA_URL_PREFIX.length)),
    (char) => char.charCodeAt(0),
  );
  return URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
}
