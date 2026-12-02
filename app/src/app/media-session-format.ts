import { isEffectMedia, isImageMedia, type MediaItem } from "../media.ts";
import { detectSessionFormat } from "../session-format.ts";
import {
  applySessionSettings,
  MIN_CANVAS_DIMENSION,
  sessionSettingsFromProject,
} from "../session-settings.ts";
import type { ProjectState } from "./types.ts";

// An imported Live set whose takes could not be read when it opened, as in
// the browser, which cannot read the disk, keeps a fallback canvas and frame
// rate and is marked `mediaFormatPending`. As its takes come online, by
// relinking or from the media cache, their analysis reaches the project
// here and the session takes the canvas size and frame rate they agree on,
// as an import that finds them does.

function isVideoMedia(item: MediaItem) {
  return item.hasVideo && !isImageMedia(item) && !isEffectMedia(item);
}

/**
 * The project with the canvas size and frame rate of its sized video media
 * when its format is still pending, or the same project. It stays pending
 * while any of its video media has not been read yet.
 */
export function adoptPendingMediaFormat(project: ProjectState): ProjectState {
  if (!project.mediaFormatPending) {
    return project;
  }

  const videos = project.mediaItems.filter(isVideoMedia);
  const sized = videos.filter((item) => item.width && item.height);
  if (!sized.length) {
    return project;
  }

  const detected = detectSessionFormat(
    sized.map((item) => ({
      width: item.width,
      height: item.height,
      frameRate: item.fps,
    })),
  );
  const settings = sessionSettingsFromProject(project);
  const formatted = applySessionSettings(project, {
    ...settings,
    ...(detected.width &&
      detected.height && {
        canvasWidth: Math.max(MIN_CANVAS_DIMENSION, detected.width),
        canvasHeight: Math.max(MIN_CANVAS_DIMENSION, detected.height),
      }),
    ...(detected.fps && { fps: detected.fps }),
  });
  const pending = sized.length < videos.length;
  return pending
    ? { ...formatted, mediaFormatPending: true }
    : { ...formatted, mediaFormatPending: undefined };
}
