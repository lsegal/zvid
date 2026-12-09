import { isEffectMedia, isImageMedia, type MediaItem } from "../media.ts";
import { detectSessionFormat } from "../session-format.ts";
import {
  applySessionSettings,
  clampFrameRate,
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

// The format the project's sized video media agree on, or null when none of
// its video media has been read yet.
function detectMediaFormat(project: ProjectState) {
  const videos = project.mediaItems.filter(isVideoMedia);
  const sized = videos.filter((item) => item.width && item.height);
  if (!sized.length) {
    return null;
  }

  const detected = detectSessionFormat(
    sized.map((item) => ({
      width: item.width,
      height: item.height,
      frameRate: item.fps,
    })),
  );
  return { detected, pending: sized.length < videos.length };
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

  const format = detectMediaFormat(project);
  if (!format) {
    return project;
  }

  const { detected, pending } = format;
  const settings = sessionSettingsFromProject(project);
  const formatted = applySessionSettings(project, {
    ...settings,
    ...(detected.width &&
      detected.height && {
        canvasWidth: Math.max(MIN_CANVAS_DIMENSION, detected.width),
        canvasHeight: Math.max(MIN_CANVAS_DIMENSION, detected.height),
      }),
    ...(detected.fps && { fps: clampFrameRate(detected.fps) }),
  });
  return pending
    ? { ...formatted, mediaFormatPending: true }
    : { ...formatted, mediaFormatPending: undefined };
}

/**
 * The notes an import gives on the format of its media, such as a note on
 * mixed sizes, when `after` is `before` with its pending format adopted from
 * its media. Empty while the format is still pending, once it was adopted
 * earlier, or when its media agree.
 */
export function adoptedMediaFormatNotes(
  before: ProjectState,
  after: ProjectState,
): string[] {
  if (!before.mediaFormatPending || after.mediaFormatPending) {
    return [];
  }

  return detectMediaFormat(after)?.detected.notes ?? [];
}
