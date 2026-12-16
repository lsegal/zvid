import { formatDuration } from "../app/format.ts";
import type {
  SourceTrackDragPreview,
  SourceTrackDropTarget,
} from "../app/types.ts";
import {
  pluralize,
  revokeObjectUrlIfNeeded,
  stripFilenameExtension,
} from "../app/util.ts";
import type { MediaItem } from "../media";
import { getSourceDropPreviewItems } from "../source-drop-preview.ts";

export function isSameDropTarget(
  a: SourceTrackDropTarget | null,
  b: SourceTrackDropTarget | null,
) {
  if (a === b) {
    return true;
  }
  if (!a || !b || a.kind !== b.kind || a.startQ !== b.startQ) {
    return false;
  }
  return a.kind !== "track" || (b.kind === "track" && a.trackId === b.trackId);
}

// A preview of media from the Media drawer shows the media's own thumbnail,
// which outlives the drag.
export function releasePreviewThumbnail(
  preview: SourceTrackDragPreview | null | undefined,
) {
  if (!preview?.mediaIds) {
    revokeObjectUrlIfNeeded(preview?.thumbnailUrl);
  }
}

function describeReadyPreview(preview: SourceTrackDragPreview) {
  if (preview.durationSeconds !== undefined) {
    return `${preview.kind === "audio" ? "Audio" : "Video"} · ${formatDuration(
      preview.durationSeconds,
    )}`;
  }
  return preview.kind === "audio" ? "Audio clip" : "Media clip";
}

// The line under the preview card's label.
export function describeSourceTrackDragPreview(
  preview: SourceTrackDragPreview | null,
) {
  if (!preview) {
    return "";
  }
  if (preview.status === "pending") {
    return "Drop to import";
  }
  if (preview.status === "loading") {
    return "Loading clip preview...";
  }
  if (preview.status !== "error") {
    return describeReadyPreview(preview);
  }
  return preview.fileCount > 1
    ? `${pluralize(preview.fileCount, "file")} ready to import`
    : "Drop to import without a preview";
}

// How many more files than the one the card shows are dragged.
export function describeSourceTrackDragOverflow(
  preview: SourceTrackDragPreview | null,
) {
  return preview && preview.status !== "pending" && preview.fileCount > 1
    ? `+${preview.fileCount - 1} more`
    : null;
}

// Most browsers hide the dragged files until drop, exposing only their
// count and MIME types, so the preview stays generic until then.
export function pendingSourceTrackDragPreview(
  fileCount: number,
): SourceTrackDragPreview {
  let label = "Media files";
  if (fileCount === 1) {
    label = "Media file";
  } else if (fileCount) {
    label = pluralize(fileCount, "media file");
  }
  return { dragKey: "", fileCount, names: [], label, status: "pending" };
}

// The card for media dragged from the Media drawer, which is already
// analyzed, so it is ready at once, with the length its In/Out points give
// the clip.
export function mediaSourceTrackDragPreview(
  dragKey: string,
  mediaIds: string[],
  items: MediaItem[],
  bpm: number,
): SourceTrackDragPreview | null {
  const first = items[0];
  if (!first) {
    return null;
  }
  const previewItems = getSourceDropPreviewItems(items, bpm);
  return {
    dragKey,
    fileCount: items.length,
    names: items.map((item) => item.name),
    label: stripFilenameExtension(first.name),
    status: "ready",
    kind: first.kind,
    durationSeconds: previewItems[0]?.durationSeconds,
    thumbnailUrl: first.thumbnailUrl,
    mediaIds,
    items: previewItems,
  };
}

// The card of the first dragged file once it is analyzed, or `current` when
// the drag moved on.
export function analyzedSourceTrackDragPreview(
  current: SourceTrackDragPreview | null,
  dragKey: string,
  previewItem: MediaItem,
  bpm: number,
): SourceTrackDragPreview | null {
  const thumbnailUrl = previewItem?.thumbnailUrl;
  if (!current || current.dragKey !== dragKey) {
    revokeObjectUrlIfNeeded(thumbnailUrl);
    return current;
  }

  if (current.thumbnailUrl !== thumbnailUrl) {
    revokeObjectUrlIfNeeded(current.thumbnailUrl);
  }

  return {
    ...current,
    label: stripFilenameExtension(previewItem.name),
    status: "ready",
    kind: previewItem.kind,
    durationSeconds: getSourceDropPreviewItems([previewItem], bpm)[0]
      ?.durationSeconds,
    thumbnailUrl,
  };
}
