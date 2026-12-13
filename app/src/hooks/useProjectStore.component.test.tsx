import { describe, expect, it } from "vitest";
import { renderHook } from "vitest-browser-react";
import {
  hydrateProjectMedia,
  patchProjectState,
} from "../app/session-project.ts";
import { mediaItem } from "../component-test/fx-projects.ts";
import {
  useProjectHistoryCommands,
  useProjectStore,
} from "./useProjectStore.ts";

// The media a tab opens with, before analysis reports what it really is.
const embedded = mediaItem({ kind: "video", hasAudio: false });
const analyzed = { ...embedded, hasAudio: true, sampleRate: 44100 };

async function renderStore() {
  const rendered = await renderHook(() =>
    useProjectStore({ access: "owner", restoredSession: null }),
  );
  await rendered.act(() => {
    rendered.result.current.dispatchProjectHistory({
      type: "replace",
      snapshot: patchProjectState(
        rendered.result.current.projectHistory.present,
        { mediaItems: [embedded] },
      ),
    });
  });
  return rendered;
}

describe("background media hydration", () => {
  it("adds no undo step and leaves the session saved", async () => {
    const { result, act } = await renderStore();

    await act(() => {
      result.current.hydrateProject((current) =>
        hydrateProjectMedia(current, [analyzed]),
      );
    });

    expect(result.current.canUndo).toBe(false);
    expect(result.current.hasUnsavedChanges).toBe(false);
    expect(result.current.projectHistory.present.mediaItems[0]).toMatchObject({
      hasAudio: true,
      sampleRate: 44100,
    });
  });

  it("keeps the redo stack, and undo keeps the analyzed media", async () => {
    const { result, act } = await renderStore();
    await act(() => {
      result.current.commitProjectChange("Rename session", (current) =>
        patchProjectState(current, { sessionName: "Edited" }),
      );
    });
    await act(() => {
      result.current.dispatchProject({ type: "undo" });
    });

    await act(() => {
      result.current.hydrateProject((current) =>
        hydrateProjectMedia(current, [analyzed]),
      );
    });

    expect(result.current.redoLabel).toBe("Rename session");
    expect(result.current.canUndo).toBe(false);

    await act(() => {
      result.current.dispatchProject({ type: "redo" });
    });
    const { present } = result.current.projectHistory;
    expect(present.sessionName).toBe("Edited");
    expect(present.mediaItems[0]).toMatchObject({ sampleRate: 44100 });

    await act(() => {
      result.current.dispatchProject({ type: "undo" });
    });
    expect(result.current.projectHistory.present.mediaItems[0]).toMatchObject({
      sampleRate: 44100,
    });
  });
});

describe("undo and redo during a gesture", () => {
  it("waits for the gesture's commit and keeps the older edit", async () => {
    const statuses: string[] = [];
    const noop = () => {};
    const { result, act } = await renderHook(() => {
      const store = useProjectStore({ access: "owner", restoredSession: null });
      const commands = useProjectHistoryCommands({
        projectHistory: store.projectHistory,
        dispatchProjectHistory: store.dispatchProjectHistory,
        projectSnapshotRef: { current: store.projectHistory.present },
        undoLabel: store.undoLabel,
        redoLabel: store.redoLabel,
        refuseReadOnlyEdit: () => false,
        setHasUnsavedChanges: store.setHasUnsavedChanges,
        finishTextEdit: noop,
        stopTimelineAudibleScrub: noop,
        setIsPlaying: noop,
        setDragPreviewClips: noop,
        setDragState: noop,
        setPendingSelection: noop,
        setTimelineDragState: noop,
        setStatus: (status) => {
          statuses.push(String(status));
        },
      });
      return { store, commands };
    });
    await act(() => {
      result.current.store.commitProjectChange("Rename session", (current) =>
        patchProjectState(current, { sessionName: "Edited" }),
      );
    });
    await act(() => {
      result.current.store.dispatchProject({
        type: "transient",
        updater: (current) =>
          patchProjectState(current, { sessionName: "Mid" }),
      });
    });

    await act(() => {
      result.current.commands.handleUndo();
    });

    expect(statuses.at(-1)).toBe("Finish the change before you undo.");
    expect(result.current.store.projectHistory.present.sessionName).toBe("Mid");
    expect(result.current.store.undoLabel).toBe("Rename session");

    await act(() => {
      result.current.store.commitProjectChange("Drag", (current) => current);
    });
    await act(() => {
      result.current.commands.handleUndo();
    });
    expect(result.current.store.projectHistory.present.sessionName).toBe(
      "Edited",
    );
    expect(result.current.store.redoLabel).toBe("Drag");
  });
});
