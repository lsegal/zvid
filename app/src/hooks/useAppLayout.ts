import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  INSPECTOR_COLLAPSED_STORAGE_KEY,
  PHONE_LABEL_WIDTH,
  PREVIEW_MIN_WIDTH,
  PREVIEW_RESIZE_KEY_STEP,
  PREVIEW_WIDTH_STORAGE_KEY,
} from "../app/constants.ts";
import {
  fxPanelRow,
  getPreviewMaxWidth,
  readInspectorCollapsed,
  readPreviewWidth,
} from "../app/layout-prefs.ts";
import { getShortcutLabels } from "../app/shortcut-labels.ts";
import { clamp } from "../app/util.ts";
import {
  AUDIO_ROW_HEIGHT,
  readAudioRowCollapsed,
  writeAudioRowCollapsed,
} from "../audio-row-section.ts";
import { usePrefersReducedMotion } from "../components/MediaSyncSkeleton";
import {
  readLayersCollapsed,
  writeLayersCollapsed,
} from "../layers-section.ts";
import { isPhoneShell } from "../mobile/shell-kind.ts";
import {
  COLLAPSED_ROW_METRICS,
  clampRowHeight,
  NO_ROW_HEIGHTS,
  pruneRowHeights,
  type RowHeights,
  type RowKind,
  resizeRow,
  toggleRowCollapsed,
} from "../row-heights.ts";
import {
  isSourceTracksSectionCollapsed,
  readSourceTracksCollapsed,
  writeSourceTracksCollapsed,
} from "../source-tracks-section.ts";
import { useFxPanelResize } from "./useFxPanelResize.ts";
import { useLabelResize } from "./useLabelResize.ts";
import { useShellKind } from "./useShellKind.ts";
import {
  handleWidthResizeKeyDown,
  releaseHeldPointerCapture,
} from "./width-resize-handle.ts";

export type AppLayoutInputs = {
  // The project's rows, whose heights outlive no row (#2233).
  lanes: readonly { id: string }[];
  sourceTracks: readonly { id: string }[];
};

// The editor's layout preferences: the FX panel's collapsed state and height, the
// source tracks section, the Layers area, the Audio row, each row's height, the track label width, and the preview width with
// its resize handle. Also the platform's shortcut labels and the reduced
// motion preference. On a phone it picks the mobile shell, where the FX
// panel is a sheet and the track labels have their own, narrower width.
export function useAppLayout({ lanes, sourceTracks }: AppLayoutInputs) {
  const sourceTrackCount = sourceTracks.length;
  const shell = useShellKind();
  const isPhone = isPhoneShell(shell);
  const [isInspectorCollapsedPref, setIsInspectorCollapsed] = useState(
    readInspectorCollapsed,
  );
  const isInspectorCollapsed = isInspectorCollapsedPref && !isPhone;
  const fxPanelResize = useFxPanelResize();
  const workspaceMainStyle =
    fxPanelResize.height === null || isPhone || isInspectorCollapsed
      ? undefined
      : ({
          "--fx-panel-row": fxPanelRow(fxPanelResize.height),
        } as CSSProperties);
  const [sourceTracksCollapsedPref, setSourceTracksCollapsedPref] = useState(
    () =>
      readSourceTracksCollapsed(
        typeof window === "undefined" ? undefined : window.localStorage,
      ),
  );
  const [isLayersCollapsed, setLayersCollapsedPref] = useState(() =>
    readLayersCollapsed(
      typeof window === "undefined" ? undefined : window.localStorage,
    ),
  );
  const [isAudioRowCollapsed, setAudioRowCollapsedPref] = useState(() =>
    readAudioRowCollapsed(
      typeof window === "undefined" ? undefined : window.localStorage,
    ),
  );
  const [rowHeights, setRowHeights] = useState<RowHeights>(NO_ROW_HEIGHTS);
  // The Audio row's expanded height; its collapse is the pref above.
  const [audioRowHeight, setAudioRowHeight] = useState(AUDIO_ROW_HEIGHT);
  const deskLabelResize = useLabelResize();
  const phoneLabelResize = useLabelResize(PHONE_LABEL_WIDTH);
  const labelResize = isPhone ? phoneLabelResize : deskLabelResize;
  const { labelWidth } = labelResize;
  const [previewWidth, setPreviewWidth] = useState(readPreviewWidth);
  const [editorGridWidth, setEditorGridWidth] = useState(0);
  const [mediaDrawerWidth, setMediaDrawerWidth] = useState(0);
  const prefersReducedMotion = usePrefersReducedMotion();
  const editorGridRef = useRef<HTMLDivElement | null>(null);
  const previewResizeRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
  } | null>(null);

  const isSourceTracksCollapsed = isSourceTracksSectionCollapsed(
    sourceTracksCollapsedPref,
    sourceTrackCount,
  );
  const setSourceTracksCollapsed = useCallback((collapsed: boolean) => {
    setSourceTracksCollapsedPref(collapsed);
    writeSourceTracksCollapsed(window.localStorage, collapsed);
  }, []);
  const setLayersCollapsed = useCallback((collapsed: boolean) => {
    setLayersCollapsedPref(collapsed);
    writeLayersCollapsed(window.localStorage, collapsed);
  }, []);
  const setAudioRowCollapsed = useCallback((collapsed: boolean) => {
    setAudioRowCollapsedPref(collapsed);
    writeAudioRowCollapsed(window.localStorage, collapsed);
  }, []);
  const toggleRowCollapsedById = useCallback((kind: RowKind, id: string) => {
    setRowHeights((heights) => toggleRowCollapsed(heights, kind, id));
  }, []);
  // A deleted row's height goes with it, so a new layer that reuses its id
  // starts at the default height.
  useEffect(() => {
    setRowHeights((heights) =>
      pruneRowHeights(
        heights,
        lanes.map((lane) => lane.id),
        sourceTracks.map((track) => track.id),
      ),
    );
  }, [lanes, sourceTracks]);
  // Every row of a new or opened session starts at its default height.
  const resetRowHeights = useCallback(() => {
    setRowHeights(NO_ROW_HEIGHTS);
  }, []);
  const resizeRowById = useCallback(
    (kind: RowKind, id: string, height: number, expandedHeight: number) => {
      setRowHeights((heights) =>
        resizeRow(heights, kind, id, height, expandedHeight),
      );
    },
    [],
  );
  // Dragged to the minimum, the Audio row collapses like its toggle does,
  // and expanding it restores expandedHeight.
  const resizeAudioRow = useCallback(
    (height: number, expandedHeight: number) => {
      const clamped = clampRowHeight(height, AUDIO_ROW_HEIGHT);
      const collapsed = clamped <= COLLAPSED_ROW_METRICS.height;
      setAudioRowHeight(collapsed ? expandedHeight : clamped);
      if (collapsed !== isAudioRowCollapsed) {
        setAudioRowCollapsed(collapsed);
      }
    },
    [isAudioRowCollapsed, setAudioRowCollapsed],
  );

  const shortcutLabels = useMemo(() => getShortcutLabels(), []);
  // Until the grid is measured the saved width stands; after that it shrinks
  // to fit while the saved preference stays as it was.
  const measuredPreviewMaxWidth = getPreviewMaxWidth(
    editorGridWidth,
    labelWidth,
    mediaDrawerWidth,
  );
  const previewMaxWidth = Number.isFinite(measuredPreviewMaxWidth)
    ? measuredPreviewMaxWidth
    : previewWidth;
  const effectivePreviewWidth = Math.min(previewWidth, previewMaxWidth);

  useEffect(() => {
    const editorGrid = editorGridRef.current;
    if (!editorGrid) {
      return;
    }

    // The Media drawer's column (drawer plus its resize handle) is the grid's
    // other column, and it changes width without the grid resizing.
    const mediaDrawerColumn = editorGrid.querySelector<HTMLElement>(
      ".media-drawer-column",
    );
    const measure = () => {
      setEditorGridWidth(editorGrid.clientWidth);
      setMediaDrawerWidth(mediaDrawerColumn?.offsetWidth ?? 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(editorGrid);
    if (mediaDrawerColumn) {
      observer.observe(mediaDrawerColumn);
    }
    return () => observer.disconnect();
  }, []);

  function toggleInspectorCollapsed() {
    const nextCollapsed = !isInspectorCollapsedPref;
    setIsInspectorCollapsed(nextCollapsed);
    try {
      window.localStorage.setItem(
        INSPECTOR_COLLAPSED_STORAGE_KEY,
        String(nextCollapsed),
      );
    } catch {
      // Storage can be unavailable (private mode, quota); the toggle still works.
    }
  }

  function commitPreviewWidth(nextWidth: number) {
    const width = clamp(
      Math.round(nextWidth),
      PREVIEW_MIN_WIDTH,
      previewMaxWidth,
    );
    setPreviewWidth(width);
    try {
      window.localStorage.setItem(PREVIEW_WIDTH_STORAGE_KEY, String(width));
    } catch {
      // Storage can be unavailable (private mode, quota); resizing still works.
    }
  }

  function handlePreviewResizePointerDown(
    event: ReactPointerEvent<HTMLHRElement>,
  ) {
    if (event.button !== 0) {
      return;
    }

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    previewResizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: effectivePreviewWidth,
    };
  }

  function handlePreviewResizePointerMove(
    event: ReactPointerEvent<HTMLHRElement>,
  ) {
    const resize = previewResizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) {
      return;
    }

    // The panel sits to the right of the handle, so dragging left widens it.
    commitPreviewWidth(resize.startWidth + resize.startX - event.clientX);
  }

  function handlePreviewResizePointerEnd(
    event: ReactPointerEvent<HTMLHRElement>,
  ) {
    if (previewResizeRef.current?.pointerId !== event.pointerId) {
      return;
    }

    previewResizeRef.current = null;
    releaseHeldPointerCapture(event);
  }

  function handlePreviewResizeKeyDown(
    event: ReactKeyboardEvent<HTMLHRElement>,
  ) {
    handleWidthResizeKeyDown(
      event,
      {
        width: effectivePreviewWidth,
        step: PREVIEW_RESIZE_KEY_STEP,
        min: PREVIEW_MIN_WIDTH,
        max: previewMaxWidth,
        // The panel sits to the right of the handle.
        growKey: "ArrowLeft",
      },
      commitPreviewWidth,
    );
  }

  return {
    shell,
    isPhone,
    isInspectorCollapsed,
    toggleInspectorCollapsed,
    // The phone's FX panel is a sheet, with its own drag.
    fxPanelResize: isPhone ? undefined : fxPanelResize,
    workspaceMainStyle,
    isSourceTracksCollapsed,
    setSourceTracksCollapsed,
    isLayersCollapsed,
    setLayersCollapsed,
    isAudioRowCollapsed,
    setAudioRowCollapsed,
    audioRowHeight,
    resizeAudioRow,
    rowHeights,
    toggleRowCollapsed: toggleRowCollapsedById,
    resizeRow: resizeRowById,
    resetRowHeights,
    labelResize,
    labelWidth,
    prefersReducedMotion,
    shortcutLabels,
    editorGridRef,
    editorGridWidth,
    previewMaxWidth,
    effectivePreviewWidth,
    commitPreviewWidth,
    handlePreviewResizePointerDown,
    handlePreviewResizePointerMove,
    handlePreviewResizePointerEnd,
    handlePreviewResizeKeyDown,
  };
}

export type AppLayout = ReturnType<typeof useAppLayout>;
