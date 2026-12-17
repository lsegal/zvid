import type { Harness } from "./contracts";
import { exportVideo } from "./export";
import { createTauriDialogs } from "./tauri-dialogs";
import { createToMediaRef } from "./tauri-media-ref";
import { createTauriSessionOpener } from "./tauri-sessions";
import { generateThumbnailFromUrlAtTime } from "./web-media";

export async function maybeCreateTauriHarness(
  base: Harness,
): Promise<Harness | null> {
  try {
    const [
      { convertFileSrc, invoke, isTauri },
      { documentDir },
      dialog,
      { revealItemInDir },
    ] = await Promise.all([
      import("@tauri-apps/api/core"),
      import("@tauri-apps/api/path"),
      import("@tauri-apps/plugin-dialog"),
      import("@tauri-apps/plugin-opener"),
    ]);

    if (!isTauri()) {
      return null;
    }

    const toMediaRef = createToMediaRef(convertFileSrc);
    const openPathSession = createTauriSessionOpener({
      invoke,
      convertFileSrc,
      documentDir,
      toMediaRef,
    });

    return {
      ...base,
      id: "tauri",
      label: "Tauri",
      capabilities: {
        ...base.capabilities,
        "native-dialogs": true,
        "session-paths": true,
        "asset-urls": true,
        "native-blob-write": true,
        "reveal-saved-file": true,
      },
      ...createTauriDialogs({ dialog, invoke, toMediaRef }),
      async openSession(selection) {
        if (selection.kind !== "path") {
          return base.openSession(selection);
        }

        return openPathSession(selection.path);
      },
      async analyzeMedia(selection, palettes, startIndex) {
        if (selection.kind === "files") {
          return base.analyzeMedia(selection, palettes, startIndex);
        }
        const analyzed = await base.analyzeMedia(
          selection,
          palettes,
          startIndex,
        );
        return analyzed.map((item, index) => ({
          ...item,
          availability: selection.refs[index].exists
            ? ("ready" as const)
            : ("offline" as const),
        }));
      },
      async readMediaBlob(target) {
        // Media unpacked from a project archive has no file on disk.
        if (target.sourcePath && !target.previewUrl.startsWith("blob:")) {
          const bytes = await invoke<number[]>("read_file_bytes", {
            path: target.sourcePath,
          });
          return new Blob([new Uint8Array(bytes)]);
        }

        return base.readMediaBlob(target);
      },
      async generateThumbnailAtTime(media, timeSeconds, size) {
        if (!media.hasVideo) {
          return undefined;
        }

        return generateThumbnailFromUrlAtTime(
          media.previewUrl,
          timeSeconds,
          size,
        );
      },
      async saveBlob(blob, target) {
        if (target.kind !== "native-path") {
          return base.saveBlob(blob, target);
        }

        const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
        await invoke("write_file_bytes", {
          path: target.path,
          bytes,
        });
        return "native-path" as const;
      },
      async revealSavedFile(target) {
        if (target.kind !== "native-path") {
          throw new Error(`Cannot reveal ${target.filename}: it has no path.`);
        }

        await revealItemInDir(target.path);
      },
      async exportVideo(request) {
        return exportVideo(request, async (blob, target) => {
          if (target.kind !== "native-path") return base.saveBlob(blob, target);
          await invoke("write_file_bytes", {
            path: target.path,
            bytes: Array.from(new Uint8Array(await blob.arrayBuffer())),
          });
          return "native-path";
        });
      },
    };
  } catch {
    return null;
  }
}
