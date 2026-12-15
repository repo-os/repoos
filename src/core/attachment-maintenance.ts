import { join } from "node:path";
import { createRepoOS } from "./repoos.js";
import { listInputs } from "./input.js";
import { sweepRepositoryAttachmentOrphans } from "./attachment-resilience.js";
import { resolveStorageProvider, DEFAULT_STORAGE_PROVIDER_ID } from "./storage/index.js";
import type { RepoOSConfig } from "./types.js";

export interface AttachmentBaseSweep {
  removed: string[];
  skippedReason?: string;
}

export interface AttachmentSweepReport {
  work: AttachmentBaseSweep;
  inputs: AttachmentBaseSweep;
}

/**
 * Explicit operator-triggered sweep for cloud namespaces with no live task or
 * input parent. Record deletion also runs this sweep; local originals are never
 * enumerated or removed.
 */
export function sweepAllAttachmentOrphans(config: RepoOSConfig): AttachmentSweepReport {
  const providerId = config.storage?.provider ?? DEFAULT_STORAGE_PROVIDER_ID;
  const repo = createRepoOS(config.root);
  const tasks = repo.getTasks();
  const liveInputNamespaces = new Set(listInputs(config).map((input) => input.id));

  const workDir = join(config.root, config.workDir);
  const inputsDir = join(config.root, config.inputsDir ?? "inputs");
  const workResolution = resolveStorageProvider(workDir, providerId);
  const inputsResolution = resolveStorageProvider(inputsDir, providerId);
  if (providerId === DEFAULT_STORAGE_PROVIDER_ID) {
    const localOnly = {
      removed: [],
      skippedReason: "local storage has no cloud namespace inventory",
    };
    return { work: localOnly, inputs: localOnly };
  }
  if (!workResolution.available || !inputsResolution.available) {
    const reason = !workResolution.available ? workResolution.reason : inputsResolution.reason;
    const unavailable = { removed: [], skippedReason: reason || "cloud provider unavailable" };
    return { work: unavailable, inputs: unavailable };
  }
  const swept = sweepRepositoryAttachmentOrphans(
    config,
    tasks.map(({ id, body }) => ({ id, body })),
    liveInputNamespaces,
  );
  return { work: { removed: swept.tasks }, inputs: { removed: swept.inputs } };
}
