import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sendDriverWake } from "../../server/driver-wake.js";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function withFakeCodex(resumeResult: unknown, run: (methods: string[]) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "repoos-fake-codex-"));
  roots.push(root);
  const socketPath = join(root, "app-server-control", "app-server-control.sock");
  mkdirSync(join(root, "app-server-control"), { recursive: true });
  vi.stubEnv("CODEX_HOME", root);
  const methods: string[] = [];
  const server = createServer((socket) => {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const request = JSON.parse(line) as { id?: number; method: string };
        methods.push(request.method);
        if (request.id !== undefined) {
          const result = request.method === "thread/resume" ? resumeResult : {};
          socket.write(`${JSON.stringify({ id: request.id, result })}\n`);
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  try {
    await run(methods);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("Codex driver wake transport", () => {
  it("resumes the registered thread and starts a turn with the batch", async () => {
    await withFakeCodex({ thread: { turns: [{ status: "completed" }] } }, async (methods) => {
      await sendDriverWake("codex-thread:thread-123", "RepoOS board events:\nreview #123: ready");
      expect(methods).toEqual(["initialize", "initialized", "thread/resume", "turn/start"]);
    });
  });

  it("does not start a second turn on a busy thread", async () => {
    await withFakeCodex({ thread: { turns: [{ status: "inProgress" }] } }, async (methods) => {
      await expect(sendDriverWake("codex-thread:thread-123", "batch")).rejects.toThrow("busy");
      expect(methods).not.toContain("turn/start");
    });
  });
});

describe("Claude Remote Control driver wake transport", () => {
  it("authenticates and posts a turn to the registered session inbox", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-fake-claude-"));
    roots.push(root);
    const socketPath = join(root, "claude.sock");
    const sessionRegistryPath = join(root, "sessions");
    mkdirSync(sessionRegistryPath);
    writeFileSync(
      join(sessionRegistryPath, "42.json"),
      JSON.stringify({ messagingSocketPath: socketPath, status: "idle" }),
    );
    const lines: unknown[] = [];
    const server = createServer((socket) => {
      let buffer = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        for (;;) {
          const newline = buffer.indexOf("\n");
          if (newline < 0) return;
          const frame = JSON.parse(buffer.slice(0, newline)) as {
            msg_id?: string;
            type?: string;
          };
          lines.push(frame);
          if (frame.type === "user")
            socket.write(
              `${JSON.stringify({ type: "control", action: "peer_message_status", status: "delivered", orig_msg_id: frame.msg_id })}\n`,
            );
          buffer = buffer.slice(newline + 1);
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      await sendDriverWake("claude-rc:session-123", "RepoOS wake batch", {
        socketPath,
        token: "fake-token",
        sessionRegistryPath,
      });
      expect(lines[0]).toEqual({ type: "auth", token: "fake-token" });
      expect(lines[1]).toMatchObject({
        msgV: 1,
        type: "user",
        from: `uds:${socketPath}`,
        message: { role: "user", content: expect.stringContaining("RepoOS wake batch") },
      });
      expect(lines[1]).not.toHaveProperty("session_id");
      expect((lines[1] as { message: { content: string } }).message.content).toContain(
        `from="uds:${socketPath}"`,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("does not inject into a busy Claude session", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-fake-claude-busy-"));
    roots.push(root);
    const socketPath = join(root, "claude.sock");
    const sessionRegistryPath = join(root, "sessions");
    mkdirSync(sessionRegistryPath);
    writeFileSync(
      join(sessionRegistryPath, "42.json"),
      JSON.stringify({ messagingSocketPath: socketPath, status: "busy" }),
    );
    await expect(
      sendDriverWake("claude-rc:session-label", "batch", {
        socketPath,
        token: "fake-token",
        sessionRegistryPath,
      }),
    ).rejects.toThrow("busy");
  });
});
