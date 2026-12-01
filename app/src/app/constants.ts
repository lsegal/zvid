import { ensureGlobalOrder, ensureLayerLayouts } from "../fx-stack.ts";
import type { Palette } from "../media.ts";
import { DEFAULT_SESSION_SETTINGS } from "../session-settings.ts";
import type { GridLineWeight } from "../timeline-grid.ts";
import type { Lane, ProjectState } from "./types.ts";

export { signatureById } from "../time-signature.ts";

// Media whose probed duration differs from the recorded one by more than
// this is probably a different file that happens to share its name.
export const RELINK_DURATION_TOLERANCE_SECONDS = 0.5;

export const LABEL_WIDTH_DEFAULT = 240;

export const LABEL_WIDTH_MIN = 120;

export const LABEL_WIDTH_MAX = 300;

export const LABEL_WIDTH_KEYBOARD_STEP = 10;

// Below this width the label rows tighten their padding and gaps.
export const LABEL_WIDTH_NARROW = 170;

export const BASE_QUARTER_PX = 28;

// The tempo range the tempo buttons and the control surface keep to.
export const BPM_MIN = 60;
export const BPM_MAX = 220;

export const GRID_LINE_COLORS: Record<GridLineWeight, string> = {
  division: "rgb(var(--tint) / 0.04)",
  beat: "rgb(var(--tint) / 0.08)",
  bar: "rgb(var(--tint) / 0.16)",
};

export const TIMELINE_SCRUB_AUDIO_TAIL_MS = 50;

// A scrub started during playback keeps audio running between pointer moves
// and only pauses it once the pointer has been held still this long.
export const TIMELINE_PLAYBACK_SCRUB_AUDIO_IDLE_MS = 150;

export const TIMELINE_DRAG_EPSILON = 0.0001;

export const RANDOM_SELECTION_BAR_INCREMENT = 0.25;

export const MAX_PEER_MEDIA_TRANSFERS = 2;

export const PEER_MEDIA_STATUS_INTERVAL_MS = 250;

// How long a clip keeps cross-fading from its skeleton to its filmstrip.
export const PEER_MEDIA_REVEAL_MS = 1200;

export const RANDOM_SELECTION_MAX_BARS = 2;

// The arrangement wand replaces the main layers with this many.
export const MAX_WAND_LAYERS = 3;

export const SOURCE_TRACK_DRAG_CLEAR_DELAY_MS = 80;

// The collaborator's name and color. Signaling servers are never saved here.
export const COLLAB_STORAGE_KEY = "zvid-collaboration";

// Per-tab signaling servers, used only when set explicitly (tests pointing at
// a local server). The app never writes the resolved default here.
export const SIGNALING_OVERRIDE_STORAGE_KEY = "zvid-signaling-override";

// Per-tab record of the room this tab joined, so a refresh can rejoin it even
// though the password is scrubbed from the address bar.
export const JOINED_ROOM_STORAGE_KEY = "zvid-joined-room";

export const INSPECTOR_COLLAPSED_STORAGE_KEY = "zvid-inspector-collapsed";

export const LABEL_WIDTH_STORAGE_KEY = "zvid-label-width";

// The width of the track labels themselves on a phone, where the label
// column is half a view of lead-in and the labels take a strip of it.
export const PHONE_LABEL_WIDTH = {
  min: 72,
  max: 200,
  default: 112,
  storageKey: "zvid-phone-label-width",
};

export const PREVIEW_WIDTH_STORAGE_KEY = "zvid-preview-width";

export const FX_PANEL_HEIGHT_STORAGE_KEY = "zvid-fx-panel-height";

// The shortest the FX panel gets when resized: its header and a useful strip
// of devices, which scroll within it.
export const FX_PANEL_MIN_HEIGHT = 120;

// What the FX panel leaves above it when resized: the 14px gap and an editor
// panel with its toolbar, transport and a track.
export const FX_PANEL_RESERVED_HEIGHT = 14 + 220;

export const FX_PANEL_RESIZE_KEY_STEP = 16;

export const PREVIEW_VOLUME_STORAGE_KEY = "zvid-preview-volume";

export const PREVIEW_TAB_STORAGE_KEY = "zvid-preview-tab";

export const AUDIO_ANALYSIS_STORAGE_KEY = "zvid-audio-analysis";

export const PREVIEW_DEFAULT_WIDTH = 280;

export const PREVIEW_MIN_WIDTH = 240;

export const PREVIEW_RESIZE_KEY_STEP = 16;

// Horizontal space the preview panel may never take from the timeline: the
// grid's right padding, the resize handle's column, and the timeline panel's
// right border. The layer headers and the Media drawer are reserved too, at
// their current widths (getPreviewMaxWidth).
export const PREVIEW_RESERVED_WIDTH = 16 + 16 + 1;

// The narrowest the timeline area, past the layer headers, gets as the
// preview widens.
export const PREVIEW_TIMELINE_MIN_WIDTH = 80;

// A new, empty session starts with a single layer.
export const DEFAULT_LANES: Lane[] = [
  { id: "1", name: "Layer 1", colorIndex: -1 },
];

// The three layers new sessions used to start with. Sessions saved without
// layers of their own still open with them, since their clips may sit on
// layers "5" and "6", and media opened on its own is spread across them.
export const LEGACY_DEFAULT_LANES: Lane[] = [
  { id: "1", name: "Layer 1", colorIndex: -1 },
  { id: "5", name: "Layer 2", colorIndex: -1 },
  { id: "6", name: "Layer 3", colorIndex: -1 },
];

export const INITIAL_PROJECT_STATE: ProjectState = {
  timelineMode: "musical",
  signatureId: "4/4",
  snapEnabled: true,
  bpm: 120,
  fps: DEFAULT_SESSION_SETTINGS.fps,
  canvasWidth: DEFAULT_SESSION_SETTINGS.canvasWidth,
  canvasHeight: DEFAULT_SESSION_SETTINGS.canvasHeight,
  zoom: 1,
  sessionName: null,
  mediaItems: [],
  lanes: DEFAULT_LANES,
  sourceTracks: [],
  sourceSpans: [],
  clips: [],
  effects: ensureGlobalOrder(
    ensureLayerLayouts(
      [],
      DEFAULT_LANES.map((lane) => lane.id),
    ),
  ),
  sourceTracksLocked: false,
  orderDefaulted: true,
  clipContentEffects: true,
  audioGainDefaulted: true,
  midiClipEffects: true,
  midiTrackEffects: true,
};

// Card colors of fill clips on layers without an accent.
export const FILL_CLIP_TINT = "#2a2d38";

export const FILL_CLIP_ACCENT = "#8d93a8";

// Bars a text clip inserted at the playhead spans.
export const TEXT_CLIP_BARS = 4;

// Bars an FX clip inserted at the playhead spans.
export const FX_CLIP_BARS = 4;

export const PALETTE: Palette[] = [
  { color: "#3d4052", accent: "#7ca1ff" },
  { color: "#444351", accent: "#ff6f9d" },
  { color: "#393d4d", accent: "#7ee0a4" },
  { color: "#474150", accent: "#f6b73c" },
  { color: "#434a58", accent: "#c38fff" },
];

export const LOCATE_OFFLINE_MEDIA_HINT =
  "Relink from File → Locate Offline Media…";
