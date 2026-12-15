import { describe, expect, test } from "vitest";
import { page } from "vitest/browser";
import {
  EDITOR_TEST_TIMEOUT,
  renderEditor,
} from "../component-test/editor.tsx";
import { insertTextClip } from "../component-test/editor-steps.ts";
import { center, click } from "../component-test/input.ts";
import { usePlayback } from "./usePlayback.ts";

// A tempo change during playback carries on from where the playhead is,
// instead of jumping back to where playback started (#1897).

const playButton = () => page.getByRole("button", { name: "Play timeline" });
const pauseButton = () => page.getByRole("button", { name: "Pause playback" });
const increaseTempo = () =>
  page.getByRole("button", { name: "Increase tempo" });

function markerX() {
  return (
    document.querySelector(".timeline-playhead-marker") as HTMLElement
  ).getBoundingClientRect().x;
}

// The playhead marker's x every frame for `durationMs`.
function samplePlayheadX(durationMs: number) {
  return new Promise<number[]>((resolve) => {
    const samples: number[] = [];
    const startedAt = performance.now();
    const sample = () => {
      samples.push(markerX());
      if (performance.now() - startedAt < durationMs) {
        requestAnimationFrame(sample);
      } else {
        resolve(samples);
      }
    };
    requestAnimationFrame(sample);
  });
}

async function pressButton(button: ReturnType<typeof playButton>) {
  await expect.element(button).toBeVisible();
  const { x, y } = center(button.element());
  await click(x, y);
}

describe(usePlayback, { timeout: EDITOR_TEST_TIMEOUT }, () => {
  test("changing the tempo during playback keeps the playhead where it is", async () => {
    await renderEditor();
    await insertTextClip();
    await expect.element(increaseTempo()).toBeVisible();
    const startX = markerX();

    await pressButton(playButton());
    await expect.element(pauseButton()).toBeVisible();
    // Let playback get well away from where it started.
    await expect.poll(markerX).toBeGreaterThan(startX + 20);

    const sampling = samplePlayheadX(1200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const beforeX = markerX();
    await pressButton(increaseTempo());
    const samples = await sampling;
    await pressButton(pauseButton());

    // The playhead never steps back, and keeps moving on from where it was.
    for (let index = 1; index < samples.length; index += 1) {
      expect(samples[index]).toBeGreaterThanOrEqual(samples[index - 1] - 1);
    }
    expect(samples.at(-1)).toBeGreaterThan(beforeX);
  });
});
