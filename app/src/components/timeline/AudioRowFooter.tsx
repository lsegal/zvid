import type { ComponentProps } from "react";
import { AudioRow } from "./AudioRow";

type AudioRowProps = ComponentProps<typeof AudioRow>;

type AudioRowFooterProps = Pick<
  AudioRowProps,
  "mix" | "openAudioMenu" | "prefersReducedMotion" | "bpm" | "playheadSignal"
> & {
  timeline: Pick<
    AudioRowProps,
    | "quarterPx"
    | "visibleTimelineStartPx"
    | "visibleTimelineWidthPx"
    | "gridStyle"
  >;
  layout: {
    isAudioRowCollapsed: boolean;
    setAudioRowCollapsed: AudioRowProps["setCollapsed"];
    audioRowHeight: number;
    resizeAudioRow: AudioRowProps["onResize"];
  };
};

// The Audio row as the timeline's footer, wired to the editor's timeline
// viewport and layout state (the App and the editor test harness share it).
export function AudioRowFooter({
  timeline,
  layout,
  ...props
}: AudioRowFooterProps) {
  return (
    <AudioRow
      {...props}
      quarterPx={timeline.quarterPx}
      visibleTimelineStartPx={timeline.visibleTimelineStartPx}
      visibleTimelineWidthPx={timeline.visibleTimelineWidthPx}
      gridStyle={timeline.gridStyle}
      isCollapsed={layout.isAudioRowCollapsed}
      setCollapsed={layout.setAudioRowCollapsed}
      expandedHeight={layout.audioRowHeight}
      onResize={layout.resizeAudioRow}
    />
  );
}
