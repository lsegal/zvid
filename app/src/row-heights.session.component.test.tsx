import { describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { query, renderApp } from "./component-test/app.tsx";
import { setViewport } from "./component-test/viewport.ts";

// Row heights are kept by row id, and every session's first layer is "1", so
// starting a new session drops every row's height (#2233).

const layer1 = () =>
  document.querySelector<HTMLElement>('[data-layer-row-id="1"]');

describe("row heights across sessions", () => {
  test("a new session's layers start at the default height", async () => {
    await setViewport({ width: 1600, height: 1200 });
    await renderApp();
    await userEvent.dblClick(
      query('[data-layer-row-id="1"] .track-label__index'),
    );
    await expect.poll(() => layer1()?.getBoundingClientRect().height).toBe(44);

    await userEvent.click(
      page.getByRole("menuitem", { name: "File", exact: true }),
    );
    await userEvent.click(page.getByRole("menuitem", { name: /^New Session/ }));
    // Nothing in the blank session is unsaved, so nothing asks to save it.
    await expect
      .poll(() => document.body.textContent)
      .toContain("Started a new session.");

    await expect.poll(() => layer1()?.getBoundingClientRect().height).toBe(66);
    expect(layer1()?.className).not.toMatch(/track-row--collapsed/);
  });
});
