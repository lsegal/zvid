import type { DragEvent as ReactDragEvent } from "react";
import { isEffectMedia, isImageMedia, type MediaItem } from "../../media";
import { endMediaDrag, startMediaDrag } from "../../media-drag.ts";
import { hasMediaRange } from "../../media-range.ts";
import {
  describeMediaSync,
  type RemoteMediaProgressMap,
} from "../../remote-media-sync";
import { MediaThumbnail } from "./MediaThumbnail";
import {
  describeMediaKind,
  formatMediaDuration,
  type MediaDrawerView,
  middleEllipsis,
} from "./media-drawer-model.ts";

export function getOptionId(mediaId: string) {
  return `media-drawer-item-${mediaId}`;
}

// Drags the item's thumbnail with its name, built from the thumbnail already
// on screen so its frame shows at once.
function setMediaDragImage(event: ReactDragEvent<HTMLElement>, name: string) {
  const image = document.createElement("div");
  image.className = "media-drag-image";
  const thumbnail = event.currentTarget
    .querySelector(".media-thumb")
    ?.cloneNode(true) as HTMLElement | undefined;
  if (thumbnail) {
    thumbnail.querySelector(".media-thumb__badge")?.remove();
    image.append(thumbnail);
  }
  const label = document.createElement("span");
  label.className = "media-drag-image__name";
  label.textContent = name;
  image.append(label);
  document.body.append(image);
  event.dataTransfer.setDragImage(image, 16, 16);
  window.setTimeout(() => image.remove(), 0);
}

// A still image has no length; an animated one shows its loop's.
function itemDuration(media: MediaItem) {
  if (isEffectMedia(media) || (isImageMedia(media) && !media.durationSeconds)) {
    return "";
  }
  return formatMediaDuration(media.durationSeconds);
}

type MediaDrawerItemProps = {
  media: MediaItem;
  view: MediaDrawerView;
  selected: boolean;
  nameMaxChars: number;
  remoteMediaProgress: RemoteMediaProgressMap;
  prefersReducedMotion: boolean;
  thumbnailUrl: string | undefined;
  onSelect: (mediaId: string) => void;
  // Click: select the item and focus the listbox.
  onClick: (mediaId: string) => void;
  onOpen: (mediaId: string) => void;
};

// One option of the Media drawer's listbox: a tile in the icon view, a row
// in the list view.
export function MediaDrawerItem({
  media,
  view,
  selected,
  nameMaxChars,
  remoteMediaProgress,
  prefersReducedMotion,
  thumbnailUrl,
  onSelect,
  onClick,
  onOpen,
}: MediaDrawerItemProps) {
  const mediaSync = describeMediaSync(
    remoteMediaProgress.get(media.id),
    media.availability,
  );
  const offline = media.availability === "offline" && !mediaSync;
  const hasRange = hasMediaRange(media);
  const duration = itemDuration(media);
  const icons = view === "icons";
  const className = [
    icons ? "media-tile" : "media-row",
    selected ? "is-selected" : "",
    offline ? "is-offline" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const badges = (
    <>
      {hasRange ? (
        <span
          className="media-badge media-badge--range"
          title="Has In/Out points"
        >
          In/Out
        </span>
      ) : null}
      {offline ? (
        <span className="media-badge media-badge--offline">Offline</span>
      ) : null}
    </>
  );

  return (
    // biome-ignore lint/a11y/useFocusableInteractive: focus stays on the listbox, which points at this item with aria-activedescendant
    // biome-ignore lint/a11y/useKeyWithClickEvents: the listbox handles keys for every item
    <div
      aria-selected={selected}
      className={className}
      data-media-id={media.id}
      data-availability={media.availability}
      // LUTs make no clips, so they don't drag onto source tracks.
      draggable={!isEffectMedia(media)}
      id={getOptionId(media.id)}
      onClick={() => onClick(media.id)}
      onDoubleClick={() => onOpen(media.id)}
      // Dragged onto a source track it adds a clip of the media, trimmed to
      // its In/Out points.
      onDragEnd={endMediaDrag}
      onDragStart={(event) => {
        onSelect(media.id);
        startMediaDrag(event.dataTransfer, [media.id]);
        setMediaDragImage(event, media.name);
      }}
      role="option"
      title={media.name}
    >
      <MediaThumbnail
        badge={icons && duration ? duration : undefined}
        media={media}
        mediaSync={mediaSync}
        prefersReducedMotion={prefersReducedMotion}
        thumbnailUrl={thumbnailUrl}
      />
      {icons ? (
        <>
          <span className="media-tile__name">
            {middleEllipsis(media.name, nameMaxChars)}
          </span>
          {hasRange || offline ? (
            <span className="media-tile__badges">{badges}</span>
          ) : null}
        </>
      ) : (
        <>
          <span className="media-row__name">
            <span className="media-row__label">{media.name}</span>
            {badges}
          </span>
          <span className="media-row__kind">{describeMediaKind(media)}</span>
          <span className="media-row__duration">{duration}</span>
        </>
      )}
    </div>
  );
}
