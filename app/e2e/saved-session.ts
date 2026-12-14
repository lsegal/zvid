import { expect, type Page } from "@playwright/test";

// The session the app autosaved to IndexedDB, as a reload restores it: its
// serialized payload, or null when nothing is saved.
export function readSavedPayload(page: Page) {
  return page.evaluate(
    () =>
      new Promise<string | null>((resolve, reject) => {
        const request = indexedDB.open("zvid-workspace");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains("sessions")) {
            database.close();
            resolve(null);
            return;
          }
          const get = database
            .transaction("sessions", "readonly")
            .objectStore("sessions")
            .get("current");
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            database.close();
            resolve(
              (get.result as { payload?: string } | undefined)?.payload ?? null,
            );
          };
        };
      }),
  );
}

// Waits until the autosave has written a session that mentions `text`.
export async function waitForSave(page: Page, text: string) {
  await expect
    .poll(async () => (await readSavedPayload(page))?.includes(text) ?? false, {
      timeout: 10_000,
    })
    .toBe(true);
}
