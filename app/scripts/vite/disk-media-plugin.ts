// Dev server plugin that opens sessions from disk and serves their media.
import type { Plugin } from "vite";
import { serveRegisteredMedia } from "./media-registry.ts";
import { handleSessionOpen, handleSessionOpenFile } from "./session-open.ts";

const MEDIA_PREFIX = "/api/media/";

export function diskMediaPlugin(): Plugin {
  return {
    name: "zvid-disk-media",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (!request.url) {
          next();
          return;
        }

        const url = new URL(request.url, "http://localhost:1420");

        if (request.method === "POST" && url.pathname === "/api/session/open") {
          await handleSessionOpen(request, response);
          return;
        }

        if (
          request.method === "POST" &&
          url.pathname === "/api/session/open-file"
        ) {
          await handleSessionOpenFile(request, response);
          return;
        }

        if (request.method === "GET" && url.pathname.startsWith(MEDIA_PREFIX)) {
          serveRegisteredMedia(
            request,
            response,
            url.pathname.slice(MEDIA_PREFIX.length),
          );
          return;
        }

        next();
      });
    },
  };
}
