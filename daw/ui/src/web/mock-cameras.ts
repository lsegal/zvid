// The mock backend's canned cameras and their formats, as in
// daw/crates/zvid-daw-ui/src/mock.rs.

import type { Camera, VideoFormat } from "../ipc/types.ts";

export const DENIED_CAMERA = "mock-denied";
export const BUSY_CAMERA = "mock-busy";
/**
 * A camera mounted on its side: its device format is landscape, but it
 * reports a quarter turn, so it shows and records portrait.
 */
export const ROTATED_CAMERA = "mock-rotated";

export function defaultCameras(): Camera[] {
  return [
    { id: "mock-builtin", name: "FaceTime HD Camera", transport: "builtIn" },
    { id: "mock-iphone", name: "iPhone Camera", transport: "continuity" },
    { id: "mock-usb", name: "Logitech BRIO", transport: "usb" },
    {
      id: ROTATED_CAMERA,
      name: "Elgato Facecam (portrait)",
      transport: "usb",
    },
    { id: DENIED_CAMERA, name: "Studio Display Camera", transport: "usb" },
    { id: BUSY_CAMERA, name: "OBS Virtual Camera", transport: "virtual" },
  ];
}

/**
 * The format shown for `camera`: its device format, turned the way its
 * frames are displayed.
 */
export function formatOf(camera: string | null): VideoFormat | null {
  if (camera === null) return null;
  const format = deviceFormatOf(camera);
  return camera === ROTATED_CAMERA
    ? { ...format, width: format.height, height: format.width }
    : format;
}

function deviceFormatOf(camera: string): VideoFormat {
  switch (camera) {
    case "mock-iphone":
    case "mock-phone":
      return { width: 1080, height: 1920, fps: [30, 1] };
    case "mock-usb":
      return { width: 3840, height: 2160, fps: [30000, 1001] };
    default:
      return { width: 1920, height: 1080, fps: [30, 1] };
  }
}
