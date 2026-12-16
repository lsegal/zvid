import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  useRef,
} from "react";
import type { MediaDrawerState } from "../../hooks/useMediaDrawer.ts";
import { isEffectMedia, isImageMedia, type MediaItem } from "../../media";
import type { RemoteMediaProgressMap } from "../../remote-media-sync";
import { getOptionId, MediaDrawerItem } from "./MediaDrawer-item.tsx";
import {
  getListIconSize,
  getNextMediaIndex,
  getTileNameMaxChars,
} from "./media-drawer-model.ts";

// How many options share the first option's row: the grid's column count.
function countColumns(listbox: HTMLElement) {
  const options = listbox.querySelectorAll<HTMLElement>('[role="option"]');
  const top = options[0]?.offsetTop;
  let columns = 0;
  for (const option of options) {
    if (option.offsetTop !== top) {
      break;
    }
    columns += 1;
  }
  return Math.max(1, columns);
}

// Images and LUTs have nothing to play in the media preview.
function canOpenMedia(media: MediaItem | undefined) {
  return !!media && !isEffectMedia(media) && !isImageMedia(media);
}

type MediaDrawerListProps = {
  drawer: MediaDrawerState;
  mediaItems: MediaItem[];
  visibleItems: MediaItem[];
  remoteMediaProgress: RemoteMediaProgressMap;
  prefersReducedMotion: boolean;
  getThumbnailUrl: (media: MediaItem) => string | undefined;
  onImport: () => void;
  onOpenMedia: (mediaId: string) => void;
};

// The Media tab's items, or what to do when there are none to show.
export function MediaDrawerList(props: MediaDrawerListProps) {
  const { mediaItems, visibleItems, drawer } = props;
  if (mediaItems.length === 0) {
    return (
      <div className="media-drawer__empty">
        <span>No media yet</span>
        <button
          className="ghost-button ghost-button--accent"
          onClick={props.onImport}
          type="button"
        >
          Import Media
        </button>
      </div>
    );
  }
  if (visibleItems.length === 0) {
    return (
      <div className="media-drawer__empty">
        <span>No media matches “{drawer.query.trim()}”</span>
      </div>
    );
  }
  return <MediaDrawerListbox {...props} />;
}

// The listbox of the items, as icons or list rows, its selection moved by
// the arrow keys and the selected item opened with Enter.
function MediaDrawerListbox({
  drawer,
  mediaItems,
  visibleItems,
  remoteMediaProgress,
  prefersReducedMotion,
  getThumbnailUrl,
  onOpenMedia,
}: MediaDrawerListProps) {
  const { view, thumbnailSize, selectedMediaId } = drawer;
  const listboxRef = useRef<HTMLDivElement | null>(null);

  function selectIndex(index: number) {
    const media = visibleItems[index];
    if (!media) {
      return;
    }
    drawer.setSelectedMediaId(media.id);
    listboxRef.current
      ?.querySelector(`#${CSS.escape(getOptionId(media.id))}`)
      ?.scrollIntoView({ block: "nearest" });
  }

  function openMedia(mediaId: string) {
    if (canOpenMedia(mediaItems.find((item) => item.id === mediaId))) {
      onOpenMedia(mediaId);
    }
  }

  function handleListKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter" && selectedMediaId) {
      event.preventDefault();
      event.stopPropagation();
      openMedia(selectedMediaId);
      return;
    }
    const index = visibleItems.findIndex(
      (media) => media.id === selectedMediaId,
    );
    const columns =
      view === "icons" && listboxRef.current
        ? countColumns(listboxRef.current)
        : 1;
    const next = getNextMediaIndex(
      event.key,
      index,
      visibleItems.length,
      columns,
    );
    if (next === undefined) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    selectIndex(next);
  }

  const activeDescendant = visibleItems.some(
    (media) => media.id === selectedMediaId,
  )
    ? getOptionId(selectedMediaId as string)
    : undefined;
  const nameMaxChars = getTileNameMaxChars(thumbnailSize);

  return (
    <>
      {view === "list" ? (
        <div aria-hidden="true" className="media-row media-row--head">
          <span />
          <span>Name</span>
          <span>Kind</span>
          <span>Duration</span>
        </div>
      ) : null}
      <div
        aria-activedescendant={activeDescendant}
        aria-label="Media items"
        data-docked-listbox=""
        className={
          view === "icons" ? "media-drawer__grid" : "media-drawer__list"
        }
        onKeyDown={handleListKeyDown}
        ref={listboxRef}
        role="listbox"
        style={
          {
            "--media-tile-size": `${thumbnailSize}px`,
            "--media-list-icon-size": `${getListIconSize(thumbnailSize)}px`,
          } as CSSProperties
        }
        tabIndex={0}
      >
        {visibleItems.map((media) => (
          <MediaDrawerItem
            key={media.id}
            media={media}
            nameMaxChars={nameMaxChars}
            onClick={(mediaId) => {
              drawer.setSelectedMediaId(mediaId);
              listboxRef.current?.focus();
            }}
            onOpen={openMedia}
            onSelect={drawer.setSelectedMediaId}
            prefersReducedMotion={prefersReducedMotion}
            remoteMediaProgress={remoteMediaProgress}
            selected={media.id === selectedMediaId}
            thumbnailUrl={getThumbnailUrl(media)}
            view={view}
          />
        ))}
      </div>
    </>
  );
}
