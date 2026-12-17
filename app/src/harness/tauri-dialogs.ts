// Native file dialogs and the window-close guard of the Tauri desktop app.
import type { ServerMediaRef } from "../session";
import type { Harness } from "./contracts";
import { MEDIA_EXTENSIONS } from "./media-extensions";
import { basename, type TauriInvoke } from "./tauri-media-ref";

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
  const { open, save } = dialog;
  return {
    async pickSession() {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [
          {
            name: "Session or Ableton Live Set",
            extensions: ["zvd", "lvp", "als", "json"],
          },
        ],
      });
      if (!selected || Array.isArray(selected)) {
        return null;
      }

      return {
        kind: "path" as const,
        path: selected,
        name: basename(selected),
      };
    },
    async pickMedia(options) {
      const selected = await open({
        multiple: options?.multiple ?? true,
        directory: false,
        filters: [
          {
            name: "Media",
            extensions: MEDIA_EXTENSIONS,
          },
        ],
      });
      if (!selected) {
        return null;
      }

      const paths = Array.isArray(selected) ? selected : [selected];
      return {
        kind: "refs" as const,
        refs: paths.map(toMediaRef),
      };
    },
    async pickMediaFolder() {
      const selected = await open({ multiple: false, directory: true });
      if (!selected || Array.isArray(selected)) {
        return null;
      }

      const paths = await invoke<string[]>("list_media_files", {
        root: selected,
        extensions: MEDIA_EXTENSIONS,
      });
      return { kind: "refs" as const, refs: paths.map(toMediaRef) };
    },
    async prepareSave(filename, options) {
      const selected = await save({
        defaultPath: filename,
        filters: options?.extensions?.length
          ? [
              {
                name: options.description ?? "Media export",
                extensions: options.extensions.map((value) =>
                  value.replace(/^\./, ""),
                ),
              },
            ]
          : undefined,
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
