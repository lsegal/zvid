// Native file dialogs and the window-close guard of the Tauri desktop app.
// The file dialogs run in the native process, which grants what the user
// picks: the file commands refuse any path never granted.
import type { ServerMediaRef } from "../session";
import type { Harness } from "./contracts";
import { MEDIA_EXTENSIONS } from "./media-extensions.ts";
import { basename, type TauriInvoke } from "./tauri-media-ref.ts";

type TauriDialog = typeof import("@tauri-apps/plugin-dialog");

type TauriDialogDeps = {
  dialog: TauriDialog;
  invoke: TauriInvoke;
  toMediaRef: (path: string) => ServerMediaRef;
};

export function createTauriDialogs({
  dialog,
  invoke,
  toMediaRef,
}: TauriDialogDeps): Pick<
  Harness,
  | "pickSession"
  | "pickMedia"
  | "pickMediaFolder"
  | "prepareSave"
  | "guardWindowClose"
> {
  return {
    async pickSession() {
      const selected = await invoke<string | null>("pick_session");
      if (!selected) {
        return null;
      }

      return {
        kind: "path" as const,
        path: selected,
        name: basename(selected),
      };
    },
    async pickMedia(options) {
      const paths = await invoke<string[] | null>("pick_media", {
        multiple: options?.multiple ?? true,
      });
      if (!paths) {
        return null;
      }

      return {
        kind: "refs" as const,
        refs: paths.map(toMediaRef),
      };
    },
    async pickMediaFolder() {
      const selected = await invoke<string | null>("pick_media_folder");
      if (!selected) {
        return null;
      }

      const paths = await invoke<string[]>("list_media_files", {
        root: selected,
        extensions: MEDIA_EXTENSIONS,
      });
      return { kind: "refs" as const, refs: paths.map(toMediaRef) };
    },
    async prepareSave(filename, options) {
      const selected = await invoke<string | null>("pick_save_path", {
        defaultName: filename,
        filter: options?.extensions?.length
          ? {
              name: options.description ?? "Media export",
              extensions: options.extensions.map((value) =>
                value.replace(/^\./, ""),
              ),
            }
          : null,
      });
      if (!selected) {
        return null;
      }

      return {
        kind: "native-path" as const,
        filename,
        path: selected,
      };
    },
    guardWindowClose(message) {
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) =>
          getCurrentWindow().onCloseRequested(async (event) => {
            const close = await dialog.ask(message, {
              title: "Export in progress",
              kind: "warning",
            });
            if (!close) {
              event.preventDefault();
            }
          }),
        )
        .then((stop) => {
          if (disposed) {
            stop();
          } else {
            unlisten = stop;
          }
        })
        .catch((error: unknown) => {
          console.warn("Cannot guard closing the window.", error);
        });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
  };
}
