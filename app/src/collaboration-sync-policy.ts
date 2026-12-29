// Which project fields a collaboration peer may set on this machine. Every
// field of every project entity that can hold a path or URL is classified,
// and the policies are typed so that a new field fails to compile until it
// is classified too (#2362):
//
// - "shared": the same on every machine; a peer's value is used as is.
// - "local": names something on one machine's disk, so a peer's value is
//   never used. This machine keeps its own value, or has none.
// - "shareable-url": a URL kept only when it means the same thing on every
//   machine (same-origin, or http(s) to a server); blob:, file:, asset:
//   and the desktop app's local asset host are dropped.
//
// collaboration-sync-policy.test.ts feeds a peer's state with every
// non-shared field set to a local path through the real remote-apply path
// and the desktop harness, and fails if that path survives or is read.

import type { ArrangementClip, SourceSpan, SourceTrack } from "./app/types.ts";
import type { MediaItem } from "./media.ts";

export type SyncScope = "shared" | "local" | "shareable-url";

// Every key of `T`, optional ones included, and no others.
export type SyncPolicy<T> = { readonly [K in keyof Required<T>]: SyncScope };

export const MEDIA_ITEM_SYNC_POLICY = {
  id: "shared",
  name: "shared",
  kind: "shared",
  durationSeconds: "shared",
  width: "shared",
  height: "shared",
  fps: "shared",
  sampleRate: "shared",
  channels: "shared",
  hasAudio: "shared",
  hasVideo: "shared",
  fileSizeBytes: "shared",
  container: "shared",
  videoCodec: "shared",
  audioCodec: "shared",
  bitrate: "shared",
  lastModified: "shared",
  color: "shared",
  accent: "shared",
  previewUrl: "shareable-url",
  thumbnailUrl: "shareable-url",
  // The desktop app reads this file to hydrate the item.
  sourcePath: "local",
  availability: "shared",
  rangeInSeconds: "shared",
  rangeOutSeconds: "shared",
  // A message, not a path.
  lastError: "shared",
} as const satisfies SyncPolicy<MediaItem>;

// Source tracks' recordings, and source and arrangement clips' media, are
// named by path: the name the media had in its session, matched against
// media items' paths and names to find the item. They are never opened as
// files, so they sync as is.
export const SOURCE_TRACK_SYNC_POLICY = {
  id: "shared",
  name: "shared",
  colorIndex: "shared",
  recordingPaths: "shared",
  fxEnabled: "shared",
  hidden: "shared",
} as const satisfies SyncPolicy<SourceTrack>;

export const SOURCE_SPAN_SYNC_POLICY = {
  id: "shared",
  sourceTrackId: "shared",
  label: "shared",
  mediaPath: "shared",
  mediaId: "shared",
  startQ: "shared",
  durationSeconds: "shared",
  trimStartSeconds: "shared",
  warp: "shared",
  fitsMedia: "shared",
  notes: "shared",
  midiTimeline: "shared",
  retimeAnchorOffsetSeconds: "shared",
  tint: "shared",
  accent: "shared",
} as const satisfies SyncPolicy<SourceSpan>;

export const ARRANGEMENT_CLIP_SYNC_POLICY = {
  id: "shared",
  kind: "shared",
  sourceSpanId: "shared",
  sourceTrackId: "shared",
  laneId: "shared",
  label: "shared",
  mediaPath: "shared",
  mediaId: "shared",
  startQ: "shared",
  durationSeconds: "shared",
  trimStartSeconds: "shared",
  sourceOffsetSeconds: "shared",
  sourceWindowStartSeconds: "shared",
  sourceWindowEndSeconds: "shared",
  sourceSpanOffsetSeconds: "shared",
  warp: "shared",
  retimeAnchorOffsetSeconds: "shared",
  tint: "shared",
  accent: "shared",
} as const satisfies SyncPolicy<ArrangementClip>;

// The project state's entity lists and the policy for their entries.
export const PROJECT_SYNC_POLICIES = {
  mediaItems: MEDIA_ITEM_SYNC_POLICY,
  sourceTracks: SOURCE_TRACK_SYNC_POLICY,
  sourceSpans: SOURCE_SPAN_SYNC_POLICY,
  clips: ARRANGEMENT_CLIP_SYNC_POLICY,
} as const;
