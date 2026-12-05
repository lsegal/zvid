import { expect, type Page } from "@playwright/test";

// The Edit menu's Undo label, without its shortcut.
export async function undoLabel(page: Page) {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const undo = page.getByRole("menu").last().getByRole("menuitem", {
    name: /^Undo/,
  });
  const label = await undo.evaluate((element) =>
    [...element.childNodes]
      .filter(
        (child) =>
          child.nodeType === Node.TEXT_NODE ||
          !(child as Element).matches("[class*='shortcut']"),
      )
      .map((child) => child.textContent ?? "")
      .join("")
      .trim(),
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  return label;
}

// Chooses Edit › Undo.
export async function undoFromMenu(page: Page) {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page
    .getByRole("menu")
    .last()
    .getByRole("menuitem", { name: /^Undo/ })
    .click();
}
