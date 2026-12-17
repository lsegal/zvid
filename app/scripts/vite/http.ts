// Small JSON request/response helpers for the dev server middleware.
import { AlsImportError } from "../../src/als-import.ts";

export type JsonResponse = {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(body?: string): void;
};

export function readJsonBody(request: NodeJS.ReadableStream) {
  return new Promise<unknown>((resolve, reject) => {
    let raw = "";

    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

export function writeJson(
  response: JsonResponse,
  statusCode: number,
  payload: unknown,
) {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.end(JSON.stringify(payload));
}

export function writeError(response: JsonResponse, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  writeJson(response, error instanceof AlsImportError ? 422 : 500, {
    error: message,
  });
}
