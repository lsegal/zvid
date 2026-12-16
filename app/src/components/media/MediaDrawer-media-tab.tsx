import { MagnifyingGlassIcon, XMarkIcon } from "@heroicons/react/24/solid";
import { useMemo } from "react";
import { formatMediaTime } from "../../app/media-preview.ts";
import type { MediaDrawerState } from "../../hooks/useMediaDrawer.ts";
import type { MediaItem } from "../../media";
import {
  describeMediaSync,
  type RemoteMediaProgressMap,
} from "../../remote-media-sync";
import type { TimeValueFormat } from "../../time-value.ts";
import { MediaDetailsPane } from "./MediaDetailsPane";
import { MediaDrawerList } from "./MediaDrawer-list.tsx";
import {
  filterMediaItems,
  formatMediaItemCount,
  THUMBNAIL_SIZE_MAX,
  THUMBNAIL_SIZE_MIN,
} from "./media-drawer-model.ts";

type MediaDrawerMediaTabProps = {
  drawer: MediaDrawerState;
  mediaItems: MediaItem[];
  selectedMedia: MediaItem | undefined;
  remoteMediaProgress: RemoteMediaProgressMap;
  prefersReducedMotion: boolean;
  timeFormat: TimeValueFormat;
  getThumbnailUrl: (media: MediaItem) => string | undefined;
  onImport: () => void;
  onOpenMedia: (mediaId: string) => void;
};

// The search field filtering the drawer's media.
function MediaDrawerSearch({ drawer }: { drawer: MediaDrawerState }) {
  const { query } = drawer;
  return (
    <div className="media-drawer__search">
      <MagnifyingGlassIcon aria-hidden="true" />
      <input
        aria-label="Search media"
        onChange={(event) => drawer.setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.stopPropagation();
            drawer.setQuery("");
          }
        }}
        placeholder="Search"
        type="text"
        value={query}
      />
      {query ? (
        <button
          aria-label="Clear search"
          className="media-drawer__clear"
          onClick={() => drawer.setQuery("")}
          type="button"
        >
          <XMarkIcon aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

// The details pane for the selected media.
function MediaDrawerDetails({
  drawer,
  selectedMedia,
  remoteMediaProgress,
  prefersReducedMotion,
  timeFormat,
  getThumbnailUrl,
}: Omit<MediaDrawerMediaTabProps, "mediaItems" | "onImport" | "onOpenMedia">) {
  return (
    <MediaDetailsPane
      durationText={
        selectedMedia
          ? formatMediaTime(selectedMedia.durationSeconds, timeFormat)
          : ""
      }
      isOpen={drawer.detailsOpen}
      media={selectedMedia}
      mediaSync={
        selectedMedia
          ? describeMediaSync(
              remoteMediaProgress.get(selectedMedia.id),
              selectedMedia.availability,
            )
          : null
      }
      onToggle={drawer.toggleDetailsOpen}
      prefersReducedMotion={prefersReducedMotion}
      thumbnailUrl={selectedMedia ? getThumbnailUrl(selectedMedia) : undefined}
    />
  );
}

// The Media tab: search, the items and the selected one's details, and the
// item count beside the thumbnail size slider.
export function MediaDrawerMediaTab(props: MediaDrawerMediaTabProps) {
  const { drawer, mediaItems } = props;
  const { query, thumbnailSize } = drawer;
  const searching = query.trim() !== "";
  const visibleItems = useMemo(
    () => filterMediaItems(mediaItems, query),
    [mediaItems, query],
  );

  return (
    <>
      <MediaDrawerSearch drawer={drawer} />

      <div className="media-drawer__content">
        <div className="media-drawer__body">
          <MediaDrawerList {...props} visibleItems={visibleItems} />
        </div>
        {mediaItems.length > 0 ? <MediaDrawerDetails {...props} /> : null}
      </div>

      <div className="media-drawer__status">
        <span className="media-drawer__count" aria-live="polite">
          {formatMediaItemCount(
            visibleItems.length,
            mediaItems.length,
            searching,
          )}
        </span>
        <input
          aria-label="Thumbnail size"
          className="media-drawer__size"
          max={THUMBNAIL_SIZE_MAX}
          min={THUMBNAIL_SIZE_MIN}
          onChange={(event) =>
            drawer.setThumbnailSize(Number(event.target.value))
          }
          step={8}
          type="range"
          value={thumbnailSize}
        />
      </div>
    </>
  );
}
