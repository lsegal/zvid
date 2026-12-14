import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  EDITOR_TEST_TIMEOUT,
  type EditorState,
  renderEditor,
  testPatternVideo,
  withMedia,
} from "./component-test/editor.tsx";
import { click } from "./component-test/input.ts";

// A read-only tab refuses edits and asks to take the session over. An edit
// it refused doesn't report success, and leaves the playhead, playback and
// selection as they were (#1889).

function boxOf(element: Element | null) {
  if (!element) {
    throw new Error("element not found");
  }
  return element.getBoundingClientRect();
}

test("a read-only tab's wand and Ctrl/Cmd-click report no edit they didn't make", {
  timeout: EDITOR_TEST_TIMEOUT,
}, async () => {
  const project = withMedia([testPatternVideo()]);
  let state: EditorState | undefined;
  await renderEditor({
    project,
    access: "read-only",
    onState: (next) => {
      state = next;
    },
  });
  const current = () => {
    if (!state) {
      throw new Error("editor not rendered");
    }
    return state;
  };
  await expect
    .poll(() => document.querySelectorAll(".source-span"))
    .toHaveLength(1);

  // Seeking isn't an edit, so the read-only tab still moves its playhead.
  const ruler = boxOf(document.querySelector(".ruler-row__content"));
  await click(ruler.x + 200, ruler.y + ruler.height / 2);
  await expect.poll(() => current().playheadQ()).toBeGreaterThan(0);
  const playheadQ = current().playheadQ();
  const status = current().status;
  const laneNames = project.lanes.map((lane) => lane.name);

  await page.getByRole("button", { name: "Randomize arrangement" }).click();
  await expect.poll(() => current().isTakeOverPromptOpen).toBe(true);
  expect(current().status).toBe(status);
  expect(current().project.clips).toEqual([]);
  expect(current().project.lanes.map((lane) => lane.name)).toEqual(laneNames);
  expect(current().playheadQ()).toBe(playheadQ);
  expect(document.querySelectorAll(".clip-card--selected")).toHaveLength(0);

  // Cmd on macOS, Ctrl elsewhere, as Playwright's ControlOrMeta.
  const sourceSpan = document.querySelector(".source-span");
  if (!sourceSpan) {
    throw new Error("source clip not found");
  }
  await userEvent.click(sourceSpan, { modifiers: ["ControlOrMeta"] });
  expect(current().isTakeOverPromptOpen).toBe(true);
  expect(current().status).toBe(status);
  expect(current().project.clips).toEqual([]);
  expect(current().project.lanes.map((lane) => lane.name)).toEqual(laneNames);
  expect(current().playheadQ()).toBe(playheadQ);
});
