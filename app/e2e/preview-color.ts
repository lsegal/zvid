import type { Page } from "@playwright/test";

export type Rgb = [number, number, number];

// The preview's color at `x`, `y` (0..1 across the canvas), read from a
// screenshot so the WebGL canvas needn't keep its drawing buffer.
export async function previewColorAt(page: Page, x = 0.3, y = 0.5) {
  const png = await page
    .locator(".composition-player__canvas")
    .screenshot({ animations: "disabled" });
  return page.evaluate(
    async ([data, atX, atY]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No 2D context");
      context.drawImage(image, 0, 0);
      const pixel = context.getImageData(
        Math.floor(image.width * atX),
        Math.floor(image.height * atY),
        1,
        1,
      ).data;
      return [pixel[0], pixel[1], pixel[2]];
    },
    [png.toString("base64"), x, y] as const,
  ) as Promise<Rgb>;
}
