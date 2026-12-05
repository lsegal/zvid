import type { Page } from "@playwright/test";

// Calls a command of the app's control surface, window.zvid, and returns its
// result, throwing when it fails.
export async function zvid<T = unknown>(
  page: Page,
  command: string,
  input: Record<string, unknown> = {},
) {
  const response = await page.evaluate(
    ([name, args]) =>
      (
        window as unknown as {
          zvid: {
            call: (
              name: string,
              args: unknown,
            ) => Promise<{ ok: boolean; result?: unknown; error?: unknown }>;
          };
        }
      ).zvid.call(name, args),
    [command, input] as const,
  );
  if (!response.ok) {
    throw new Error(`${command} failed: ${JSON.stringify(response.error)}`);
  }
  return response.result as T;
}
