import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { RouteContext } from "./routes/types.js";
import { getScreenshot } from "./routes/tasks.js";
import { registerStorageProvider, unregisterStorageProvider } from "../core/storage/index.js";
import { taskAttachmentStore } from "../core/attachment-reference.js";

describe("attachment request authorization", () => {
  const roots: string[] = [];
  afterEach(() => {
    unregisterStorageProvider("test-cloud");
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ["auth enabled", { enabled: true }],
    ["auth disabled", undefined],
  ])("denies an unauthenticated cloud request with %s", (_label, auth) => {
    registerStorageProvider("test-cloud", () => ({
      id: "test-cloud",
      put: () => ({}),
      get: () => null,
      list: () => [],
      remove: () => false,
      removeNamespace: () => {},
    }));
    const root = mkdtempSync(join(tmpdir(), "repoos-attachment-auth-"));
    roots.push(root);
    const writes: Array<{ status: number; body?: unknown }> = [];
    const res = {
      writeHead: (status: number) => writes.push({ status }),
      end: (body?: unknown) => writes.push({ status: 0, body }),
    } as unknown as ServerResponse;
    const ctx = {
      config: { root, auth, storage: { provider: "test-cloud" } },
      index: { getTask: () => ({ id: "0123" }) },
    } as unknown as RouteContext;

    getScreenshot(ctx, { headers: {} } as IncomingMessage, res, {
      param1: "0123",
      param2: "att_private.png",
    });

    expect(writes[0]?.status).toBe(401);
    expect(writes.map((write) => write.body)).not.toContain(Buffer.from("attachment bytes"));
  });

  it("serves local attachments when the configured provider is unavailable", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-attachment-fallback-"));
    roots.push(root);
    const config = {
      root,
      workDir: "work",
      storage: { provider: "missing-provider" },
    } as RouteContext["config"];
    taskAttachmentStore(config).put("0123", "att_local.png", Buffer.from("local bytes"));
    const writes: Array<{ status: number; body?: unknown }> = [];
    const res = {
      writeHead: (status: number) => writes.push({ status }),
      end: (body?: unknown) => writes.push({ status: 0, body }),
    } as unknown as ServerResponse;
    getScreenshot(
      { config, index: { getTask: () => ({ id: "0123" }) } } as unknown as RouteContext,
      { headers: {} } as IncomingMessage,
      res,
      { param1: "0123", param2: "att_local.png" },
    );
    expect(writes[0]?.status).toBe(200);
  });

  it("does not serve a same-id attachment stored in a different repository", () => {
    const repoA = mkdtempSync(join(tmpdir(), "repoos-attachment-repo-a-"));
    const repoB = mkdtempSync(join(tmpdir(), "repoos-attachment-repo-b-"));
    roots.push(repoA, repoB);
    const taskId = "0123";
    taskAttachmentStore({
      root: repoB,
      workDir: "work",
      storage: { provider: "local" },
    } as RouteContext["config"]).put(taskId, "att_private.png", Buffer.from("private bytes"));

    const writes: Array<{ status: number; body?: unknown }> = [];
    const res = {
      writeHead: (status: number) => writes.push({ status }),
      end: (body?: unknown) => writes.push({ status: 0, body }),
    } as unknown as ServerResponse;
    const ctx = {
      config: { root: repoA, workDir: "work", storage: { provider: "local" } },
      index: { getTask: () => ({ id: taskId }) },
    } as unknown as RouteContext;

    getScreenshot(ctx, { headers: {} } as IncomingMessage, res, {
      param1: taskId,
      param2: "att_private.png",
    });

    expect(writes[0]?.status).toBe(404);
    expect(writes.map((write) => write.body)).not.toContain(Buffer.from("private bytes"));
  });
});
