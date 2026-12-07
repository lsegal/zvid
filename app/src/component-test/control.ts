import type { ControlResult } from "../control/types.ts";
import "../hooks/useControlSurface.ts";

// Calls a command of the control surface App installs as `window.zvid`, the
// way an agent does, and returns its result, throwing when it fails.
// biome-ignore lint/suspicious/noExplicitAny: command results are JSON
export async function callZvid<T = any>(
  name: string,
  input?: unknown,
): Promise<T> {
  const zvid = window.zvid;
  if (!zvid) throw new Error("window.zvid is not installed");
  const result: ControlResult = await zvid.call(name, input);
  if (!result.ok) {
    throw new Error(`${name}: ${result.error.code}: ${result.error.message}`);
  }
  return result.result as T;
}
