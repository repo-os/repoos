import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRepoOS } from "./repoos.js";
import { createInput, removeInputAttachments, saveInputAttachment } from "./input.js";
import { sweepAllAttachmentOrphans } from "./attachment-maintenance.js";
import {
  createResilientAttachmentProvider,
  sweepAttachmentOrphans,
  sweepRepositoryAttachmentOrphans,
} from "./attachment-resilience.js";
import { localStorageProvider } from "./storage/local.js";
import { registerStorageProvider, unregisterStorageProvider } from "./storage/index.js";
import { deleteTaskFile } from "../server/write.js";
import {
  removeTaskAttachments,
  resolveTaskAttachmentReference,
  taskAttachmentApiPath,
} from "./attachment-reference.js";
import type { StorageProvider } from "./storage/types.js";

const providerId = "lifecycle-test-cloud";

describe("attachment lifecycle (#0665)", () => {
  it("keeps other namespaces intact when only the task file is unlinked", async () => {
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

  it("cleans a deleted task's cloud namespace and resolves a restored record from its local mirror", async () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-lifecycle-"));
    const objects = new Map<string, Buffer>();
    const cloud: StorageProvider = {
      id: providerId,
      put(namespace, name, data) {
        objects.set(`${namespace}/${name}`, Buffer.from(data));
        return {};
      },
      get(namespace, name) {
        return objects.get(`${namespace}/${name}`) ?? null;
      },
      list(namespace) {
        return [...objects.keys()]
          .filter((key) => key.startsWith(`${namespace}/`))
          .map((key) => key.slice(namespace.length + 1));
      },
      remove(namespace, name) {
        return objects.delete(`${namespace}/${name}`);
      },
      removeNamespace(namespace) {
        for (const key of objects.keys()) {
          if (key.startsWith(`${namespace}/`)) objects.delete(key);
        }
      },
    };
    registerStorageProvider(providerId, () => cloud);
    try {
      const repo = createRepoOS(root);
      repo.config.storage = { provider: providerId };
      const task = repo.createTask({ title: "cloud deleted task" });
      const other = repo.createTask({ title: "other task" });
      const objectName = "att_lifecycle.png";
      const bytes = Buffer.from("cloud bytes");
      const local = localStorageProvider(join(root, repo.config.workDir));
      const store = createResilientAttachmentProvider(join(root, repo.config.workDir), providerId);
      store.put(task.id, objectName, bytes);
      store.put(other.id, objectName, Buffer.from("other bytes"));
      const original = readFileSync(task.absPath, "utf8");
      const ref = taskAttachmentApiPath(task.id, objectName);
      writeFileSync(task.absPath, `${original}\n![evidence](${ref})\n`);
      const withReference = readFileSync(task.absPath);

      await deleteTaskFile(repo.config, task.absPath);
      removeTaskAttachments(repo.config, task.id, [`![reuse](${ref})`]);
      expect(objects.has(`${task.id}/${objectName}`)).toBe(true);
      removeTaskAttachments(repo.config, task.id, [`[reuse](${ref})`]);
      expect(objects.has(`${task.id}/${objectName}`)).toBe(true);
      removeTaskAttachments(repo.config, task.id, []);
      expect(objects.has(`${task.id}/${objectName}`)).toBe(false);
      expect(local.get(task.id, objectName)?.toString()).toBe("cloud bytes");

      writeFileSync(task.absPath, withReference);
      expect(
        resolveTaskAttachmentReference(repo.config, task.id, objectName)?.data.toString(),
      ).toBe("cloud bytes");
      expect(objects.has(`${task.id}/${objectName}`)).toBe(false);
      expect(objects.get(`${other.id}/${objectName}`)?.toString()).toBe("other bytes");
    } finally {
      unregisterStorageProvider(providerId);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("retains local task and input originals when the configured cloud is unavailable", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-lifecycle-unavailable-"));
    try {
      const repo = createRepoOS(root);
      const unavailableId = "lifecycle-unavailable-cloud";
      registerStorageProvider(unavailableId, () => ({
        id: unavailableId,
        status: () => ({ available: false, reason: "credentials missing" }),
        put: () => ({ error: "credentials missing" }),
        get: () => null,
        list: () => [],
        remove: () => false,
        removeNamespace: () => {
          throw new Error("unavailable cloud must not receive cleanup");
        },
      }));
      repo.config.storage = { provider: unavailableId };
      const taskStore = localStorageProvider(join(root, repo.config.workDir));
      const inputStore = localStorageProvider(join(root, repo.config.inputsDir ?? "inputs"));
      taskStore.put("0123", "a.png", Buffer.from("task"));
      inputStore.put("input-1", "a.png", Buffer.from("input"));
      removeTaskAttachments(repo.config, "0123", []);
      removeInputAttachments(repo.config, "input-1");
      expect(taskStore.get("0123", "a.png")?.toString()).toBe("task");
      expect(inputStore.get("input-1", "a.png")?.toString()).toBe("input");
    } finally {
      unregisterStorageProvider("lifecycle-unavailable-cloud");
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("sweeps pre-existing cloud orphans on deletion and retries namespaces left by a failed delete", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-lifecycle-sweep-"));
    const namespaces = new Set(["orphan-before", "orphan-failed", "live"]);
    let failFirstDelete = true;
    const sweepId = "lifecycle-sweep-cloud";
    registerStorageProvider(sweepId, () => ({
      id: sweepId,
      put: () => ({}),
      get: () => null,
      list: () => [],
      remove: () => false,
      removeNamespace: (namespace) => {
        if (namespace === "orphan-failed" && failFirstDelete) {
          failFirstDelete = false;
          return;
        }
        namespaces.delete(namespace);
      },
      listNamespaces: () => [...namespaces],
    }));
    try {
      expect(sweepAttachmentOrphans(join(root, "work"), sweepId, ["live"])).toEqual([
        "orphan-before",
        "orphan-failed",
      ]);
      expect(namespaces.has("orphan-before")).toBe(false);
      expect(namespaces.has("orphan-failed")).toBe(false);
      expect(namespaces.has("live")).toBe(true);
    } finally {
      unregisterStorageProvider(sweepId);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("sweeps task and input cloud orphans from a repository snapshot", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-lifecycle-periodic-"));
    const taskNamespaces = new Set(["live-task", "referenced-task", "stale-task"]);
    const inputNamespaces = new Set(["live-input", "stale-input"]);
    const sweepId = "lifecycle-periodic-cloud";
    try {
      const repo = createRepoOS(root);
      repo.config.storage = { provider: sweepId };
      // Separate inventories per attachment base, as real providers do.
      registerStorageProvider(sweepId, (baseDir) => ({
        id: sweepId,
        put: () => ({}),
        get: () => null,
        list: () => [],
        remove: () => false,
        removeNamespace: (namespace) => {
          (baseDir.endsWith("work") ? taskNamespaces : inputNamespaces).delete(namespace);
        },
        listNamespaces: () => [...(baseDir.endsWith("work") ? taskNamespaces : inputNamespaces)],
      }));
      const result = sweepRepositoryAttachmentOrphans(
        repo.config,
        [
          { id: "live-task", body: "" },
          { id: "another-task", body: "![reuse](/api/tasks/referenced-task/attachments/a.png)" },
        ],
        ["live-input"],
      );
      expect(result.tasks).toEqual(["stale-task"]);
      expect(result.inputs).toEqual(["stale-input"]);
      expect(taskNamespaces).toEqual(new Set(["live-task", "referenced-task"]));
      expect(inputNamespaces).toEqual(new Set(["live-input"]));
    } finally {
      unregisterStorageProvider(sweepId);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("manual repository sweep removes pre-existing orphans and preserves local originals", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-lifecycle-manual-sweep-"));
    const taskNamespaces = new Set<string>();
    const inputNamespaces = new Set<string>();
    const sweepId = "lifecycle-manual-sweep-cloud";
    try {
      const repo = createRepoOS(root);
      repo.config.storage = { provider: sweepId };
      const live = repo.createTask({ title: "live task" });
      repo.createTask({
        title: "reference holder",
        body: "![kept](/api/tasks/deleted-task/attachments/kept.png)",
      });
      const input = createInput(repo.config, "live input");
      taskNamespaces.add(live.id);
      taskNamespaces.add("deleted-task");
      taskNamespaces.add("task-orphan");
      inputNamespaces.add(input.id);
      inputNamespaces.add("input-orphan");
      registerStorageProvider(sweepId, (baseDir) => ({
        id: sweepId,
        put: () => ({}),
        get: () => null,
        list: () => [],
        remove: () => false,
        removeNamespace(namespace) {
          (baseDir.endsWith("work") ? taskNamespaces : inputNamespaces).delete(namespace);
        },
        listNamespaces: () => [...(baseDir.endsWith("work") ? taskNamespaces : inputNamespaces)],
      }));
      const workLocal = localStorageProvider(join(root, repo.config.workDir));
      const inputLocal = localStorageProvider(join(root, repo.config.inputsDir ?? "inputs"));
      workLocal.put("task-orphan", "a.png", Buffer.from("local task"));
      inputLocal.put("input-orphan", "a.png", Buffer.from("local input"));

      const report = sweepAllAttachmentOrphans(repo.config);
      expect(report.work.removed).toEqual(["task-orphan"]);
      expect(report.inputs.removed).toEqual(["input-orphan"]);
      expect(taskNamespaces).toEqual(new Set([live.id, "deleted-task"]));
      expect(inputNamespaces).toEqual(new Set([input.id]));
      expect(workLocal.get("task-orphan", "a.png")?.toString()).toBe("local task");
      expect(inputLocal.get("input-orphan", "a.png")?.toString()).toBe("local input");
    } finally {
      unregisterStorageProvider(sweepId);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("removes a cloud input namespace while retaining local originals and other inputs", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-lifecycle-"));
    const cloudRoot = mkdtempSync(join(tmpdir(), "repoos-lifecycle-cloud-"));
    let cloudNamespaces: string[] = [];
    registerStorageProvider(providerId, () => {
      const store = localStorageProvider(cloudRoot);
      return {
        ...store,
        id: providerId,
        listNamespaces: () => cloudNamespaces,
      };
    });
    try {
      const repo = createRepoOS(root);
      repo.config.storage = { provider: providerId };
      const input = createInput(repo.config, "first");
      const other = createInput(repo.config, "second");
      cloudNamespaces = [input.id, other.id, "orphan-before-deletion"];
      localStorageProvider(cloudRoot).put(
        "orphan-before-deletion",
        "stale.png",
        Buffer.from("orphan"),
      );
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
      expect(cloud.get("orphan-before-deletion", "stale.png")).toBeNull();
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

  it("removes local-only input attachments immediately with no recoverable mirror", () => {
    const root = mkdtempSync(join(tmpdir(), "repoos-lifecycle-"));
    try {
      const repo = createRepoOS(root);
      const input = createInput(repo.config, "local input");
      saveInputAttachment(
        repo.config,
        input.id,
        "image.png",
        Buffer.from("local bytes").toString("base64"),
      );
      const local = localStorageProvider(join(root, repo.config.inputsDir ?? "inputs"));
      removeInputAttachments(repo.config, input.id);
      expect(local.get(input.id, "image.png")).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
