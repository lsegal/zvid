import { describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { FxClipEditor, insertClip } from "./component-test/fx-clip.tsx";
import {
  EMPTY_PROJECT,
  mediaItem,
  withClipFromSpan,
  withDroppedMedia,
} from "./component-test/fx-projects.ts";
import { describeFxClip, isFxClip } from "./fx-clip.ts";

// Insert FX Clip adds an empty FX clip over the timeline selection and
// selects it, so the FX panel's Clip section opens on its stack.

describe("FX clip", { timeout: 60_000 }, () => {
  test("Insert FX Clip adds an empty FX clip that lists its effects", async () => {
    // The selection menu's Insert FX Clip over quarters 1-6 of Layer 1.
    const inserted = await insertClip(EMPTY_PROJECT, "fx", "1", 1, 5);
    const added = inserted.project.clips.find(
      (clip) => clip.id === inserted.clipId,
    );
    expect(isFxClip(added)).toBe(true);
    expect(added?.laneId).toBe("1");
    expect(inserted.project.clips.filter(isFxClip)).toHaveLength(1);
    // The new clip is selected and the timeline selection is gone.
    expect(inserted.selectedClipId).toBe(inserted.clipId);
    expect(inserted.pendingSelection).toBeNull();

    let project = inserted.project;
    await render(
      <FxClipEditor
        project={project}
        selection={{ clipId: inserted.clipId }}
        onChange={(history) => {
          project = history.present;
        }}
      />,
    );

    const cards = () =>
      document.querySelectorAll<HTMLElement>(
        '[data-timeline-lane-id="1"] .clip-card--fx',
      );
    expect(cards()).toHaveLength(1);
    const clip = cards()[0];
    expect(clip.classList.contains("clip-card--selected")).toBe(true);
    expect(clip.querySelector(".clip-card__glyph")?.textContent).toBe("FX");
    const label = () => clip.querySelector("strong")?.textContent;
    expect(label()).toBe("FX (empty)");

    // The Clip section's add menu offers only effects that work on what is
    // beneath the clip.
    await userEvent.click(
      page.getByRole("button", { name: "Add device to this clip" }),
    );
    const menu = page.getByRole("menu").first();
    await expect.element(menu).toBeVisible();
    expect(
      menu.getByRole("menuitem", { name: "Text", exact: true }).elements(),
    ).toHaveLength(0);
    menu
      .getByRole("menuitem", { name: "Transform", exact: true })
      .element()
      .focus();
    await userEvent.keyboard("{ArrowRight}");
    const submenu = () => page.getByRole("menu").last();
    await expect
      .element(submenu().getByRole("menuitem", { name: /^Transform/ }))
      .toBeVisible();
    await expect
      .element(submenu().getByRole("menuitem", { name: /^Order / }))
      .toBeVisible();
    expect(
      submenu()
        .getByRole("menuitem", { name: /^Layout/ })
        .elements(),
    ).toHaveLength(0);

    menu
      .getByRole("menuitem", { name: "Color", exact: true })
      .element()
      .focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .element(submenu().getByRole("menuitem", { name: /^Colorize/ }))
      .toBeVisible();
    expect(
      submenu()
        .getByRole("menuitem", { name: /^Color(?!ize)/ })
        .elements(),
    ).toHaveLength(0);
    await userEvent.click(
      submenu().getByRole("menuitem", { name: /^Colorize/ }),
    );

    await expect.poll(label).toBe("FX · Colorize");
    expect([...cards()]).toEqual([clip]);
    expect(describeFxClip(project.effects, inserted.clipId)).toBe(
      "FX · Colorize",
    );
  });
});

// Insert Fill/Text/FX Clip replace what they cover on their layer, as every
// other way of placing a clip does, so the layer never holds two clips at
// once (#2230).
describe("Inserting a layer clip over a media clip", {
  timeout: 60_000,
}, () => {
  for (const kind of ["fill", "text", "fx"] as const) {
    test(`Insert ${kind} clip splits the media clip it lands inside`, async () => {
      const dropped = withDroppedMedia(
        EMPTY_PROJECT,
        mediaItem({ kind: "video", durationSeconds: 8 }),
      );
      const { project, clip: media } = withClipFromSpan(
        dropped.project,
        dropped.span,
        "1",
      );
      const quartersPerSecond = project.bpm / 60;
      const mediaEndQ =
        media.startQ + media.durationSeconds * quartersPerSecond;

      // Over quarters 2-6 of the media clip: both uncovered sides stay,
      // split around the inserted clip (#2432).
      const startQ = media.startQ + 2;
      const inserted = await insertClip(project, kind, "1", startQ, 4);

      const onLayer = inserted.project.clips
        .filter((clip) => clip.laneId === "1")
        .sort((a, b) => a.startQ - b.startQ);
      expect(onLayer.map((clip) => clip.id)).toEqual([
        media.id,
        inserted.clipId,
        `${media.id}~split`,
      ]);
      const [left, , right] = onLayer;
      expect(left.startQ).toBeCloseTo(media.startQ);
      expect(left.durationSeconds * quartersPerSecond).toBeCloseTo(2);
      expect(right.startQ).toBeCloseTo(startQ + 4);
      expect(
        right.startQ + right.durationSeconds * quartersPerSecond,
      ).toBeCloseTo(mediaEndQ);
      // Both pieces still play the same footage at each point in time.
      expect(left.sourceOffsetSeconds).toBeCloseTo(media.sourceOffsetSeconds);
      expect(right.sourceOffsetSeconds).toBeCloseTo(media.sourceOffsetSeconds);
      expect(inserted.selectedClipId).toBe(inserted.clipId);
    });
  }
});
