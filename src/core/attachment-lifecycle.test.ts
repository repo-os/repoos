import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRepoOS } from "./repoos.js";
import { createInput, removeInputAttachments, saveInputAttachment } from "./input.js";
import { createResilientAttachmentProvider } from "./attachment-resilience.js";
import { localStorageProvider } from "./storage/local.js";
import { registerStorageProvider, unregisterStorageProvider } from "./storage/index.js";
import { deleteTaskFile } from "../server/write.js";

const providerId = "lifecycle-test-cloud";

describe("attachment lifecycle limitations (#0665)", () => {
  it("retains task bytes and other references after task deletion and record restore", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-lifecycle-"));
    try {
      const repo = createRepoOS(root);
      const task = repo.createTask({ title: "deleted task" });
      const other = repo.createTask({ title: "other task" });
      const store = localStorageProvider(join(root, repo.config.workDir));
      store.put(task.id, "image.png", Buffer.from("first"));
      store.put(other.id, "image.png", Buffer.from("second"));
      const record = readFileSync(task.absPath);
      await deleteTaskFile(repo.config, task.absPath);
      expect(existsSync(task.absPath)).toBe(false);
      expect(store.get(task.id, "image.png")?.toString()).toBe("first");
      expect(store.get(other.id, "image.png")?.toString()).toBe("second");
      writeFileSync(task.absPath, record);
      expect(store.get(task.id, "image.png")?.toString()).toBe("first");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("removes a cloud input namespace while retaining local originals and other inputs", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-lifecycle-"));
    const cloudRoot = mkdtempSync(join(tmpdir(), "repoos-lifecycle-cloud-"));
    registerStorageProvider(providerId, () => ({
      ...localStorageProvider(cloudRoot),
      id: providerId,
    }));
    try {
      const repo = createRepoOS(root);
      repo.config.storage = { provider: providerId };
      const input = createInput(repo.config, "first");
      const other = createInput(repo.config, "second");
      saveInputAttachment(
        repo.config,
        input.id,
        "image.png",
        Buffer.from("first").toString("base64"),
      );
      saveInputAttachment(
        repo.config,
        other.id,
        "image.png",
        Buffer.from("second").toString("base64"),
      );
      const local = localStorageProvider(join(root, repo.config.inputsDir ?? "inputs"));
      const cloud = localStorageProvider(cloudRoot);
      removeInputAttachments(repo.config, input.id);
      expect(cloud.get(input.id, "image.png")).toBeNull();
      expect(local.get(input.id, "image.png")?.toString()).toBe("first");
      expect(cloud.get(other.id, "image.png")?.toString()).toBe("second");
      expect(
        createResilientAttachmentProvider(join(root, "inputs"), providerId)
          .get(input.id, "image.png")
          ?.toString(),
      ).toBe("first");
    } finally {
      unregisterStorageProvider(providerId);
      rmSync(root, { recursive: true, force: true });
      rmSync(cloudRoot, { recursive: true, force: true });
    }
  });
});
