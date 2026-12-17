// The IPC commands the web driver answers, as `Protocol::invoke` runs them
// in daw/crates/zvid-daw-ui/src/protocol.rs.

import { BackendError, type MockBackend } from "./mock-backend.ts";

/** Where the driver pretends to install the Live companion script. */
const LIVE_SCRIPT_PATH = "User Library/Remote Scripts/ZVID_Capture";

/** What the driver did on the desktop's behalf, oldest first. */
export type DesktopAction =
  | { action: "revealTake"; id: string }
  | { action: "openPrivacySettings" }
  | { action: "installLiveScript" };

/** What a command acts on. */
export type CommandContext = {
  backend: MockBackend;
  desktop: DesktopAction[];
};

/** Runs one command; `id` reads the `{"id": string}` argument. */
type Command = (context: CommandContext, id: () => string) => unknown;

const COMMANDS: Record<string, Command> = {
  getStatus: ({ backend }) => backend.status(),
  listCameras: ({ backend }) => backend.cameras(),
  selectCamera: ({ backend }, id) => {
    backend.selectCamera(id());
    return null;
  },
  refreshDevices: ({ backend }) => backend.refreshDevices(),
  arm: ({ backend }) => {
    backend.arm();
    return null;
  },
  disarm: ({ backend }) => {
    backend.disarm();
    return null;
  },
  listTakes: ({ backend }) => backend.takes(),
  revealTake: ({ backend, desktop }, id) => {
    const take = backend.take(id());
    if (!take) throw new BackendError("notFound", "unknown take");
    if (take.missing) {
      throw new BackendError("notFound", "the take's file is missing");
    }
    desktop.push({ action: "revealTake", id: take.id });
    return null;
  },
  openPrivacySettings: ({ desktop }) => {
    desktop.push({ action: "openPrivacySettings" });
    return null;
  },
  installLiveScript: ({ desktop }) => {
    desktop.push({ action: "installLiveScript" });
    return { path: LIVE_SCRIPT_PATH };
  },
};

/** Runs an IPC command, as `Protocol::invoke` does. */
export function invokeCommand(
  context: CommandContext,
  command: string,
  args: unknown,
): unknown {
  if (!Object.hasOwn(COMMANDS, command)) {
    throw new BackendError("invalidRequest", `unknown command ${command}`);
  }
  const id = (): string => {
    const value = (args as { id?: unknown } | null)?.id;
    if (typeof value !== "string") {
      throw new BackendError(
        "invalidRequest",
        `${command} needs {"id": string}`,
      );
    }
    return value;
  };
  return COMMANDS[command](context, id);
}
