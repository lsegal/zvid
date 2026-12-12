import type { Page } from "@playwright/test";

// Makes the page report no HEVC encoder, whatever the machine has, so the
// unsupported-codec path runs everywhere.
export async function reportNoHevcEncoder(page: Page) {
  await page.addInitScript(() => {
    const isConfigSupported = VideoEncoder.isConfigSupported.bind(VideoEncoder);
    VideoEncoder.isConfigSupported = async (config) =>
      /^(hev|hvc)1/.test(config.codec)
        ? { supported: false, config }
        : isConfigSupported(config);
  });
}
