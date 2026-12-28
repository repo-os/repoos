/**
 * Reconcile the "no driver is listening" attention item (#1361).
 */
import {
  driverExpected,
  driverNoListenerThresholdMs,
  driverNeededWaitAnchors,
  NO_DRIVER_LISTENING_ATTENTION_ID,
  noDriverListeningDetail,
  shouldRaiseNoDriverListening,
} from "../core/driver-no-listener.js";
import type { DriverBrief } from "../core/driver-brief.js";
import type { RepoOSConfig } from "../core/types.js";
import { gatherLandable } from "./landable.js";
import { DriverRegistrationStore } from "./driver-registration.js";
import { grokBuildWakeDisabled } from "./driver-wake.js";
import type { AttentionEventStore } from "./attention-events.js";
import type { LiveIndex } from "./live-index.js";
import type { ReviewManager } from "./review.js";
import { assembleDriverBrief } from "./driver-brief.js";
import type { AgentRunner } from "./agents.js";
import type { JobCoordinator } from "./integration-job.js";
import type { CloseOutOutcomeStore } from "./close-out-outcome.js";

let noDriverListeningWarningActive = false;

export function driverNoListenerWarningActive(): boolean {
  return noDriverListeningWarningActive;
}

export interface DriverNoListenerDeps {
  config: RepoOSConfig;
  index: LiveIndex;
  runner: AgentRunner;
  jobCoordinator: JobCoordinator;
  closeOutOutcomes?: CloseOutOutcomeStore;
  reviews: ReviewManager;
  attentionEvents?: AttentionEventStore;
  bumpAttention?: () => void;
}

async function collectDriverNeededAnchors(
  deps: Pick<DriverNoListenerDeps, "config" | "index" | "reviews">,
  brief: DriverBrief,
): Promise<string[]> {
  const anchors: string[] = [];
  const at = brief.generatedAt;

  for (const job of brief.failedCloseOuts) {
    if (job.failedAt && Number.isFinite(Date.parse(job.failedAt))) anchors.push(job.failedAt);
    else if (job.enqueuedAt && Number.isFinite(Date.parse(job.enqueuedAt)))
      anchors.push(job.enqueuedAt);
  }

  for (const group of brief.tasksByStatus) {
    for (const task of group.tasks) {
      if (!task.needsInputReason) continue;
      const anchor = task.needsInputOccurrence ?? task.at ?? at;
      if (Number.isFinite(Date.parse(anchor))) anchors.push(anchor);
    }
  }

  const reviewTasks = brief.tasksByStatus.find((g) => g.status === "review")?.tasks ?? [];
  for (const task of reviewTasks) {
    if (task.needsInputReason) continue;
    const full = deps.index.getTask(task.id);
    if (!full) continue;
    const landable = await gatherLandable(deps.config, full, deps.reviews.read(task.id));
    if (landable.landable !== true) continue;
    const anchor = full.updated_at ?? task.at ?? at;
    if (Number.isFinite(Date.parse(anchor))) anchors.push(anchor);
  }

  return anchors;
}

function clearNoDriverListening(deps: DriverNoListenerDeps): void {
  noDriverListeningWarningActive = false;
  if (!deps.attentionEvents) return;
  deps.attentionEvents.remove(NO_DRIVER_LISTENING_ATTENTION_ID);
  deps.bumpAttention?.();
}

export async function reconcileNoDriverListening(deps: DriverNoListenerDeps): Promise<void> {
  const store = new DriverRegistrationStore(deps.config.root);
  const failedGrokWake = (registration: { wakeMethod?: string | null } | null) =>
    !!registration?.wakeMethod?.startsWith("grok-build:") &&
    grokBuildWakeDisabled(deps.config.root);
  const activeWake = () => {
    const wake = store.currentWake();
    return wake &&
      !(wake.wakeMethod?.startsWith("grok-build:") && grokBuildWakeDisabled(deps.config.root))
      ? wake
      : null;
  };
  const hasLiveDriver = () =>
    !failedGrokWake(store.current()) && (store.current() !== null || activeWake() !== null);
  if (!driverExpected(deps.config) || hasLiveDriver()) {
    clearNoDriverListening(deps);
    return;
  }

  const brief = await assembleDriverBrief({
    config: deps.config,
    index: deps.index,
    runner: deps.runner,
    jobCoordinator: deps.jobCoordinator,
    closeOutOutcomes: deps.closeOutOutcomes,
  });
  if (!driverExpected(deps.config) || hasLiveDriver()) {
    clearNoDriverListening(deps);
    return;
  }
  const anchors = await collectDriverNeededAnchors(deps, brief);
  const nowMs = Date.now();
  if (!shouldRaiseNoDriverListening(deps.config, anchors, false, nowMs)) {
    clearNoDriverListening(deps);
    return;
  }
  if (!driverExpected(deps.config) || hasLiveDriver()) {
    clearNoDriverListening(deps);
    return;
  }

  if (!deps.attentionEvents) return;
  const oldest = driverNeededWaitAnchors(anchors);
  const waitMinutes =
    oldest !== null ? (nowMs - oldest) / 60_000 : driverNoListenerThresholdMs(deps.config) / 60_000;
  const already = deps.attentionEvents
    .list()
    .some((ev) => ev.id === NO_DRIVER_LISTENING_ATTENTION_ID);
  deps.attentionEvents.record({
    id: NO_DRIVER_LISTENING_ATTENTION_ID,
    kind: "noDriverListening",
    taskId: null,
    message: "No driver is listening",
    detail: noDriverListeningDetail(waitMinutes),
    at: new Date(nowMs).toISOString(),
  });
  noDriverListeningWarningActive = true;
  if (!already) deps.bumpAttention?.();
}

/** Driver row for health/status/dashboard — no landability work. */
export function driverRegistrationView(config: RepoOSConfig, nowMs = Date.now()) {
  const store = new DriverRegistrationStore(config.root);
  const wake = store.currentWake();
  const wakeActive =
    !!wake?.wakeMethod &&
    !(wake.wakeMethod.startsWith("grok-build:") && grokBuildWakeDisabled(config.root));
  const current = store.current(nowMs);
  const currentFailed =
    !!current?.wakeMethod?.startsWith("grok-build:") && grokBuildWakeDisabled(config.root);
  const registration = (currentFailed ? null : current) ?? (wakeActive ? wake : null);
  return {
    expected: driverExpected(config),
    noListenerThresholdMinutes: config.driver?.noListenerThresholdMinutes ?? 30,
    registered: registration !== null,
    wakeActive,
    name: registration?.name ?? null,
    listeningSince: registration?.listeningSince ?? null,
    lastSeen: registration?.lastSeen ?? null,
  };
}
