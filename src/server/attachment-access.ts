import type { IncomingMessage, ServerResponse } from "node:http";
import type { RepoOSConfig } from "../core/types.js";
import { getCurrentUser } from "./routes/auth.js";

/** Re-resolve the session and current role for every attachment request. */
export function authorizeAttachmentRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: RepoOSConfig,
): boolean {
  if (config.auth?.enabled && getCurrentUser(req, config)) return true;
  if (!config.auth?.enabled && config.storage?.provider !== "neon") return true;
  res.writeHead(401, { "Cache-Control": "no-store", "Content-Type": "text/plain" });
  res.end("Authentication required");
  return false;
}

export function redirectAttachment(res: ServerResponse, url: string): void {
  res.writeHead(302, {
    Location: url,
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
  });
  res.end();
}
