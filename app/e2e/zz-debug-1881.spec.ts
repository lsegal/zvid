import { test } from "@playwright/test";
import { zvid } from "./control-surface.ts";
test.use({ viewport: { width: 1280, height: 800 } });
test("dbg", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "zvid" in window);
  await zvid(page, "update_session", { bpm: 120, fps: 30, canvasWidth: 320, canvasHeight: 180 });
  const s: any = await zvid(page, "get_session");
  for (const e of s.effects) if (e.effectName === "Order") await zvid(page, "remove_effect", { effectId: e.id });
  const { clip }: any = await zvid(page, "add_clip", { kind: "fill", layerId: s.layers[0].id, startBeats: 0, durationBeats: 16, color: "#ffffff" });
  const eff: any = await zvid(page, "add_effect", { effectName: "Opacity", target: "clip", targetId: clip.id });
  await zvid(page, "set_effect_parameter", { effectId: eff.id, key: "Opacity", value: 0.5 });
  await zvid(page, "select_clip", { clipId: clip.id });
  await page.locator('.fx-chain .fx-device-panel[aria-label="Color"] .fx-device-panel__animate').click();
  const sec = page.locator('.fx-panel section[aria-label="Opacity animation"]');
  await sec.getByRole("button", { name: "LFO", exact: true }).click();
  await sec.getByRole("combobox", { name: "Shape" }).click();
  await page.getByRole("option", { name: "Square", exact: true }).click();
  await sec.getByRole("combobox", { name: "Rate" }).click();
  await page.getByRole("option", { name: "1 Bar", exact: true }).click();
  await sec.getByRole("button", { name: /^Depth: .*Edit value$/ }).dblclick();
  const input = sec.getByRole("textbox", { name: "Depth value" });
  await input.fill("2.0");
  await input.press("Enter");
  const s2: any = await zvid(page, "get_session");
  console.log(JSON.stringify(s2.effects.filter((e: any) => e.effectName === "Opacity")));
  for (const b of [0.5, 2.5]) {
    await zvid(page, "set_playhead", { beats: b });
    await page.waitForTimeout(1000);
    await page.screenshot({ path: `/tmp/dbg1881/b${b}.png` });
  }
});
