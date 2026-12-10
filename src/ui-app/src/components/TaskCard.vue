<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted, onBeforeUnmount, watch, nextTick } from "vue";
import type { Task, TaskCheckRun } from "../types";
import { api, JSON_OPTS } from "../api";
import { FileText, User } from "lucide-vue-next";
import { useUiStore } from "../stores/ui";
import { useRepoStore } from "../stores/repo";
import { useConfigStore } from "../stores/config";
import { useNoticesStore } from "../stores/notices";
import { recordOrigin, takeOrigin } from "../lib/flip";
import { parseReviewVerdict } from "../lib/reviewVerdict";
import { reportPredatesLatestHandoff } from "../lib/reviewFreshness";
import { autoRepairHint } from "../lib/retryHints";
import {
  needsInputBannerText,
  needsInputStatusLabel,
  needsInputSurfaces,
  formatNeedsInputDetailForDisplay,
  needsInputDetailUsesLineClamp,
} from "../lib/needs-input-ui";
import RestartTaskDialog from "./RestartTaskDialog.vue";
import ActivityIndicator from "./ActivityIndicator.vue";
import DoneErrorCard from "./DoneErrorCard.vue";
import AgentModelModal from "./AgentModelModal.vue";
import HotfixBadge from "./HotfixBadge.vue";
import { confirmDependencyOverride } from "../lib/task-dependencies";
import DependencyChip from "./DependencyChip.vue";
import { resolveEffectiveAgent } from "../lib/effective-agent";
import { closeOutFailureCutoff, isStaleDoneError } from "../lib/closeOutAttempt";
import {
  integrationActiveCopy,
  integrationEvidencePromptHidden,
  integrationProgressCardLabel,
  integrationPipelineRole,
  integrationPipelineStalled,
  integrationQueuedCopy,
} from "../lib/integration-pipeline-ui";
import { remotePoolQueueHintForTaskChecks } from "../lib/remote-pool-queue";
import { localQueueHintForTask } from "../lib/local-queue-hint";
import { activeEngineerCardHint, activeEngineerCardBlocksInterrupt } from "../lib/active-task-card";
import {
  agentLastActivityTip,
  cardHintDataTip,
  firstValidActivityTimestamp,
  stateElapsedTip,
} from "../lib/card-activity-recency";
import { CHECK_WAIT_STALLED_MS } from "../../../core/check-wait.js";
import { resolveSharedTaskCardStatus } from "../lib/task-card-status.js";
import {
  AWAITING_FRESH_REVIEW_LABEL,
  PM_WORKING_LABEL,
  REVIEWER_RUNNING_LABEL,
  STARTING_LABEL,
} from "../lib/task-status-copy";
import { toCheckProgress, type CheckProgress } from "../lib/check-progress";
import { activeTaskChecksBusy, isReusedCheckOutput } from "../lib/checks-card-status";
import ChecksProgressDisplay from "./ChecksProgressDisplay.vue";
import { formatDuration } from "../lib/time";
import { useNow } from "../composables/useNow";
import { isHoldActive, taskIsHeld } from "../../../core/task-selection.js";
import { splitAgentFailureDetail } from "../../../core/agent-failure.js";
import { Clock3 } from "lucide-vue-next";
import ConfirmDialog from "./ConfirmDialog.vue";

const holdNow = useNow();
const props = withDefaults(
  defineProps<{ task: Task; dragEnabled?: boolean; highlighted?: boolean }>(),
  {
    dragEnabled: true,
    highlighted: false,
  },
);

const ui = useUiStore();
const repo = useRepoStore();
const config = useConfigStore();
const notices = useNoticesStore();

/** Live slow-check flag from the attention feed (#0720). */
const slowCheck = computed(() => notices.slowRunByTask[props.task.id]);
const handoffProgress = computed(
  () =>
    (repo.taskChecks[props.task.id] ?? []).find((run) => run.running) ??
    repo.handoffStatuses[props.task.id]?.progress ??
    null,
);
const handoffStatus = computed(() => repo.handoffStatuses[props.task.id] ?? null);
const cardCheckRun = computed(
  () => (repo.taskChecks[props.task.id] ?? []).find((run) => run.running) ?? null,
);
const showCardCheckProgress = computed(() => {
  const id = props.task.id;
  const status = repo.handoffStatuses[id];
  const slot = repo.localCheckSlotForTask(id, now.value);
  const stale =
    status?.stale === true || (slot?.ageMs != null && slot.ageMs >= CHECK_WAIT_STALLED_MS);
  // Progress is only a snapshot. Once its handoff or local slot is stale, it
  // must not keep painting activity unless a live check or fresh slot confirms
  // that work has started again (including a re-run after review passed).
  if (stale && !cardCheckRun.value && (!slot || slot.ageMs >= CHECK_WAIT_STALLED_MS)) return false;
  return activeTaskChecksBusy(repo, id, now.value);
});
function cardCheckProgressFields(run: TaskCheckRun | null): CheckProgress | null {
  if (!run) return handoffProgress.value;
  return toCheckProgress(run);
}
const cardChecksDisplay = computed(() => {
  const id = props.task.id;
  const status = handoffStatus.value;
  const run = cardCheckRun.value;
  const slot = repo.localCheckSlotForTask(id, now.value);
  const startedAt = status?.startedAt ?? run?.startedAt ?? null;
  let elapsed: string | null = null;
  if (startedAt) elapsed = formatDuration(Math.max(0, now.value - Date.parse(startedAt)));
  else if (slot?.ageMs != null) elapsed = formatDuration(slot.ageMs);
  const progress = cardCheckProgressFields(run);
  const stale =
    status?.stale === true || (slot?.ageMs != null && slot.ageMs >= CHECK_WAIT_STALLED_MS);
  return {
    progress,
    elapsed,
    reused: isReusedCheckOutput(run?.output),
    slow: !!slowCheck.value,
    stale,
    handoffStep:
      !progress && !run ? (status?.step ?? repo.handoffSteps[id] ?? (slot ? "check" : null)) : null,
  };
});

/**
 * One chip per area (#0583). The parsed board payload carries `areas`;
 * older servers (or locally-constructed tasks) fall back to splitting the
 * joined `area` string on the canonical comma.
 */
const taskAreaChips = computed<string[]>(() => {
  if (Array.isArray(props.task.areas) && props.task.areas.length) return props.task.areas;
  return props.task.area ? props.task.area.split(",").map((s) => s.trim()) : [];
});

/**
 * The task is held out of ALL automation (#0960): the `hold` flag is set OR a
 * `hold` tag is present, and any optional auto-release time has not yet passed.
 * Drives the card's "Held" badge and status hint. Uses `isHoldActive` so a held
 * task is shown whether parked by flag or by tag, and vanishes once the hold
 * auto-releases — mirroring the server's single predicate.
 */
const held = computed(() =>
  // Short-circuit on the time-independent hold fields before reading the
  // shared clock (#1018). Without this every card's `held` computed subscribed
  // to the one-second clock, so hundreds of cards re-evaluated it every second
  // even though a task with no hold can never become held as time passes.
  taskIsHeld(props.task) && isHoldActive(props.task, holdNow.value) ? props.task : null,
);

/** Keep the board on the same server landability result as the task drawer. */
const landable = computed(() => repo.landableFor(props.task.id));
const reviewChecksRunning = computed(() => {
  const handoff = repo.handoffStatuses[props.task.id];
  const handoffBlocksReview = handoff?.state === "running" && handoff.stale !== true;
  return (repo.taskChecks[props.task.id] ?? []).some((run) => run.running) || handoffBlocksReview;
});
const landableBlocker = computed(() =>
  landable.value?.checks.find((check) => check.status === "fail"),
);
const landableReason = computed(() => {
  if (reviewChecksRunning.value) return "Checks are still running.";
  if (!landable.value) return "Checking merge readiness…";
  if (landable.value.landable) return "";
  return landableBlocker.value
    ? `${landableBlocker.value.label}: ${landableBlocker.value.detail}${landableBlocker.value.nextStep ? ` — ${landableBlocker.value.nextStep}` : ""}`
    : "Merge readiness checks have not passed.";
});
let landablePoll: ReturnType<typeof setInterval> | undefined;
function syncLandablePoll(id: string, status: Task["status"]): void {
  if (landablePoll) clearInterval(landablePoll);
  landablePoll = undefined;
  if (
    status !== "review" ||
    (typeof document !== "undefined" && document.visibilityState === "hidden")
  )
    return;
  if (landable.value?.landable && !reviewChecksRunning.value) return;
  void repo.loadLandable(id);
  landablePoll = setInterval(() => {
    if (
      (!repo.landableFor(id)?.landable || reviewChecksRunning.value) &&
      (typeof document === "undefined" || document.visibilityState !== "hidden")
    )
      void repo.loadLandable(id);
  }, 5_000);
}
watch(
  () =>
    [
      props.task.id,
      props.task.status,
      landable.value?.landable,
      reviewChecksRunning.value,
    ] as const,
  ([id, status]) => syncLandablePoll(id, status),
  { immediate: true },
);
function onLandableVisibilityChange(): void {
  syncLandablePoll(props.task.id, props.task.status);
}
onMounted(() => document.addEventListener("visibilitychange", onLandableVisibilityChange));
onUnmounted(() => {
  if (landablePoll) clearInterval(landablePoll);
  document.removeEventListener("visibilitychange", onLandableVisibilityChange);
});

/**
 * Effective per-task agent/model assignments shown by the card's robot toggle.
 * The compact board snapshot carries the lightweight overrides so this need
 * not fetch or open the task drawer first.
 */
type AssignmentRole = "pm" | "engineer" | "reviewer";
interface AgentAssignment {
  key: AssignmentRole;
  label: "PM" | "EN" | "RV";
  cli: string;
  model: string;
  agent: string;
  baseCli: string;
  baseModel: string;
}

const agentAssignments = computed(() => {
  const enabled = (config.agents ?? []).filter((a) => a.enabled);
  const t = props.task;
  const resolve = (
    key: AssignmentRole,
    label: AgentAssignment["label"],
    agentOverride: string | null | undefined,
    cliOverride: string | null | undefined,
    modelOverride: string | null | undefined,
  ): AgentAssignment => {
    const a = resolveEffectiveAgent(enabled, { agentOverride, cliOverride, modelOverride }, key);
    return {
      key,
      label,
      cli: a.cli,
      model: a.model,
      agent: a.name,
      baseCli: a.baseCli,
      baseModel: a.baseModel,
    };
  };
  return [
    resolve("pm", "PM", t.pmAgentOverride, t.pmCliOverride, t.pmModelOverride),
    resolve("engineer", "EN", t.agentOverride, t.cliOverride, t.modelOverride),
    resolve("reviewer", "RV", t.reviewAgentOverride, t.reviewCliOverride, t.reviewModelOverride),
  ];
});

/** The compact assignment table only opens or closes from the robot button. */
const agentPanelOpen = ref(false);
const DEFAULT_AGENT_POPOVER_CLOSE_S = 15;
const agentPopoverCloseSeconds = computed(() => {
  const board = config.data?.board as { agentPopoverCloseSeconds?: unknown } | undefined;
  const seconds = board?.agentPopoverCloseSeconds;
  if (typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0) {
    return Math.floor(seconds);
  }
  return DEFAULT_AGENT_POPOVER_CLOSE_S;
});
let agentPanelTimer: ReturnType<typeof setTimeout> | null = null;
function clearAgentPanelTimer(): void {
  if (agentPanelTimer) clearTimeout(agentPanelTimer);
  agentPanelTimer = null;
}
/** Restarts the auto-close timer. Zero seconds leaves the panel open. */
function armAgentPanelTimer(): void {
  clearAgentPanelTimer();
  const seconds = agentPopoverCloseSeconds.value;
  if (!agentPanelOpen.value || seconds <= 0) return;
  agentPanelTimer = setTimeout(() => {
    agentPanelOpen.value = false;
    agentPanelTimer = null;
  }, seconds * 1000);
}
function toggleAgentPanel(): void {
  agentPanelOpen.value = !agentPanelOpen.value;
  if (agentPanelOpen.value) armAgentPanelTimer();
  else clearAgentPanelTimer();
}

const agentPreviewOpen = ref(false);
const agentPreviewStyle = ref<Record<string, string>>({});
const agentPreviewId = `task-agent-preview-${props.task.id}`;
let agentPreviewDismissTimer: ReturnType<typeof setTimeout> | null = null;
function clearAgentPreviewDismiss(): void {
  if (agentPreviewDismissTimer) clearTimeout(agentPreviewDismissTimer);
  agentPreviewDismissTimer = null;
}
/**
 * Set while returning focus to the trigger, so the trigger's own focus-open
 * doesn't undo that return (focusing the trigger reopens the preview).
 * Consumed synchronously by the focus event `focus()` dispatches; a nextTick
 * backstop clears it in case focus never dispatches, so it can't swallow the
 * next genuine keyboard open.
 */
let returningFocusToTrigger = false;
function returnFocusToTrigger(): void {
  returningFocusToTrigger = true;
  agentTrigger.value?.focus();
  void nextTick().then(() => {
    returningFocusToTrigger = false;
  });
}
async function showAgentPreview(event: FocusEvent | MouseEvent): Promise<void> {
  if (event.type === "focus" && returningFocusToTrigger) {
    returningFocusToTrigger = false;
    return;
  }
  clearAgentPreviewDismiss();
  const button = event.currentTarget;
  if (!(button instanceof HTMLElement)) return;
  const rect = button.getBoundingClientRect();
  const margin = 12;
  const width = Math.min(360, Math.max(220, window.innerWidth - margin * 2));
  const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin));
  agentPreviewStyle.value = {
    left: `${left}px`,
    top: `${Math.max(margin, Math.min(rect.bottom + 8, window.innerHeight - margin))}px`,
    transform: "none",
    width: `${width}px`,
    maxHeight: `${Math.max(0, window.innerHeight - margin * 2)}px`,
  };
  agentPreviewOpen.value = true;
  await nextTick();
  const preview = document.getElementById(agentPreviewId);
  if (!preview || !agentPreviewOpen.value) return;
  const height = Math.min(preview.getBoundingClientRect().height, window.innerHeight - margin * 2);
  const above = rect.top >= height + margin + 8;
  const preferredTop = above ? rect.top - height - 8 : rect.bottom + 8;
  const top = Math.max(margin, Math.min(preferredTop, window.innerHeight - height - margin));
  agentPreviewStyle.value = { ...agentPreviewStyle.value, top: `${top}px` };
}
function scheduleAgentPreviewDismiss(): void {
  clearAgentPreviewDismiss();
  agentPreviewDismissTimer = setTimeout(() => {
    agentPreviewOpen.value = false;
    agentPreviewDismissTimer = null;
  }, 120);
}
function openAgentAssignments(): void {
  clearAgentPreviewDismiss();
  agentPreviewOpen.value = false;
  toggleAgentPanel();
}
/**
 * A hover-preview row opens the same editor the robot button opens, focused
 * on that row's role: the click-opened assignment panel, plus the agent/model
 * picker for the role (the editor supports per-role focus via the modal).
 */
function openPreviewAssignment(assignment: AgentAssignment): void {
  clearAgentPreviewDismiss();
  agentPreviewOpen.value = false;
  if (!agentPanelOpen.value) {
    agentPanelOpen.value = true;
  }
  armAgentPanelTimer();
  openAssignmentModal(assignment);
}
/**
 * Keyboard focus management for the hover preview. The preview is teleported
 * to `body`, so it sits last in tab order: without intervention, Tab from the
 * trigger walks the card while the 120 ms dismiss timer closes the preview
 * before a keyboard user can reach a row. Tab from the trigger (and only then)
 * moves focus into the first row instead; Shift+Tab on the first row returns
 * to the trigger; Escape closes and returns to the trigger. Leaving via Tab
 * from any other row keeps default order — the focusout timer dismisses the
 * preview once focus is outside it.
 */
const agentTrigger = ref<HTMLButtonElement | null>(null);
function previewRows(): HTMLElement[] {
  const preview = document.getElementById(agentPreviewId);
  if (!preview) return [];
  return [...preview.querySelectorAll<HTMLElement>("[data-test-id^='task-agent-preview-row-']")];
}
function focusPreviewRow(index: number): void {
  previewRows()[index]?.focus();
}
function onAgentTriggerTab(event: KeyboardEvent): void {
  if (!agentPreviewOpen.value || event.shiftKey) return;
  event.preventDefault();
  focusPreviewRow(0);
}
function onPreviewRowTab(event: KeyboardEvent, index: number): void {
  if (!event.shiftKey || index !== 0) return;
  event.preventDefault();
  returnFocusToTrigger();
}
function closeAgentPreviewToTrigger(): void {
  clearAgentPreviewDismiss();
  agentPreviewOpen.value = false;
  returnFocusToTrigger();
}
/** The trigger discloses the panel; while the preview is open it also names it. */
const agentTriggerControls = computed(() =>
  agentPreviewOpen.value
    ? `${agentPreviewId} task-agent-panel-${props.task.id}`
    : `task-agent-panel-${props.task.id}`,
);
onBeforeUnmount(() => {
  clearAgentPreviewDismiss();
  clearAgentPanelTimer();
});

const assignmentModalOpen = ref(false);
const assignmentModalRole = ref<AssignmentRole | null>(null);
const assignmentModalCli = ref("");
const assignmentModalModel = ref("");
const modalAssignment = computed(
  () => agentAssignments.value.find((a) => a.key === assignmentModalRole.value) ?? null,
);
const assignmentCliOptions = computed(() => {
  const current = assignmentModalCli.value;
  const options = config.agentsMeta.clis ?? [];
  return current && !options.includes(current) ? [current, ...options] : options;
});
const assignmentModelOptions = computed(() =>
  config.modelsFor(assignmentModalCli.value, assignmentModalModel.value || undefined),
);

function openAssignmentModal(assignment: AgentAssignment): void {
  assignmentModalRole.value = assignment.key;
  assignmentModalCli.value = assignment.cli;
  assignmentModalModel.value = assignment.model;
  assignmentModalOpen.value = true;
}

function onAssignmentCli(cli: string): void {
  assignmentModalCli.value = cli;
}

async function onAssignmentModel(model: string): Promise<void> {
  assignmentModalModel.value = model;
  const assignment = modalAssignment.value;
  if (!assignment) return;
  const cliOverride =
    assignmentModalCli.value === assignment.baseCli ? null : assignmentModalCli.value;
  const modelOverride =
    assignmentModalCli.value === assignment.baseCli &&
    assignmentModalModel.value === assignment.baseModel
      ? null
      : assignmentModalCli.value !== assignment.baseCli && assignmentModalModel.value === "default"
        ? null
        : assignmentModalModel.value;
  const patch =
    assignment.key === "pm"
      ? { pmCliOverride: cliOverride, pmModelOverride: modelOverride }
      : assignment.key === "engineer"
        ? { cliOverride, modelOverride }
        : { reviewCliOverride: cliOverride, reviewModelOverride: modelOverride };
  try {
    await repo.patchTask(props.task.id, patch);
  } catch (err) {
    repo.onError(err);
  }
}

const busy = ref(false);
const dragging = ref(false);

/** Root card element — needed to read/seed FLIP rects for the glide (#0292). */
const rootEl = ref<HTMLElement | null>(null);

/**
 * The top line (id, type, hotfix and merge badges, priority, robot) stays on
 * one row (#1279), and nothing on it is cut short. When the row cannot hold
 * everything, it gives way in this order, each step measured after render:
 * 1. "feature" becomes "feat";
 * 2. the hotfix and merge badges move to the chip row under the title, and the
 *    full word is tried again, so "feat" stays only if "feature" still clips.
 * The type always stays on the top line: any other type keeps its own text,
 * truncated only as a last resort. The id, priority and robot never shrink.
 * The fit re-runs when the card resizes or the state that changes the row's
 * content changes.
 */
const topLineEl = ref<HTMLElement | null>(null);
const typeChipEl = ref<HTMLElement | null>(null);
const typeCompact = ref(false);
const badgesBelow = ref(false);
const typeLabel = computed(() =>
  typeCompact.value && props.task.type === "feature" ? "feat" : props.task.type,
);
let topLineObserver: ResizeObserver | null = null;

/** Whether an element's text is currently cut short. */
function clipped(el: Element | null): boolean {
  return !!el && el.scrollWidth > el.clientWidth + 1;
}

/** Whether a badge on the top line (hotfix or merge) is cut short. */
function badgeClipped(): boolean {
  return [...(topLineEl.value?.querySelectorAll(".hotfix-badge, .tc-merge") ?? [])].some(clipped);
}

function fitTopLine(): void {
  typeCompact.value = false;
  badgesBelow.value = false;
  const steps: Array<() => void> = [
    () => {
      if (clipped(typeChipEl.value)) typeCompact.value = true;
    },
    () => {
      // Moving the badges frees the row, so the full word is tried again.
      if (badgeClipped()) {
        badgesBelow.value = true;
        typeCompact.value = false;
      }
    },
    () => {
      if (clipped(typeChipEl.value)) typeCompact.value = true;
    },
  ];
  // Each step runs after the previous one has rendered, so it measures the
  // row as it now is.
  const run = (i: number): void => {
    if (i >= steps.length) return;
    void nextTick(() => {
      steps[i]!();
      run(i + 1);
    });
  };
  run(0);
}

watch(
  () => [
    props.task.id,
    props.task.type,
    props.task.priority,
    props.task.status,
    props.task.hotfix,
    props.task.hotfixTarget,
    props.task.needsMerge,
  ],
  fitTopLine,
  { flush: "post" },
);

/** Resolve the "reduce motion" system preference; true means animations off. */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    !!window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Whether the card should glide on this mount: the opt-in setting is on, the
 *  system allows motion, and this card is actually mid-transition. */
function shouldGlide(): boolean {
  return (
    ui.glideAnimations && !prefersReducedMotion() && repo.transitionState?.id === props.task.id
  );
}

const GLIDE_DURATION_MS = 480;
const GLIDE_EASING = "cubic-bezier(.22,1,.36,1)";

const CARD_REMOTE_POLL_MS = 5_000;
// `<script setup>` executes per card instance; keeping the handle in a ref
// makes the independent mount/update/unmount lifecycle explicit.
const cardRemotePoll = ref<ReturnType<typeof setInterval> | undefined>(undefined);

function stopCardRemotePoll(): void {
  if (cardRemotePoll.value !== undefined) {
    clearInterval(cardRemotePoll.value);
    cardRemotePoll.value = undefined;
  }
}

function syncCardRemotePoll(id: string, status: string, running: boolean): void {
  stopCardRemotePoll();
  if (status !== "active" || !running) return;
  // #1018: polling pauses while the document is hidden — the remote check
  // state cannot be seen, and a board left open in the background must not
  // keep hitting the server every 5s for every running card.
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  void repo.refreshTaskChecks(id, { remoteOnly: true });
  cardRemotePoll.value = setInterval(() => {
    void repo.refreshTaskChecks(id, { remoteOnly: true });
  }, CARD_REMOTE_POLL_MS);
}

onMounted(() => {
  // Hydrate check runs so a reload mid-handoff still reads "running checks"
  // instead of "paused" (SSE only delivers events from now on).
  const id = props.task.id;
  if (props.task.status === "active" || props.task.status === "review") {
    void repo.refreshHandoffStatus(id);
  }
  if (props.task.status === "active") {
    void repo.refreshLocalCheckSlots();
  }
  if (props.task.status === "active" && repo.taskChecks[id] === undefined) {
    void repo.refreshTaskChecks(id);
  }
  syncCardRemotePoll(id, props.task.status, repo.isRunning(id));
});

onMounted(() => {
  fitTopLine();
  if ("ResizeObserver" in window && topLineEl.value) {
    topLineObserver = new ResizeObserver(() => fitTopLine());
    topLineObserver.observe(topLineEl.value);
  }
});
onBeforeUnmount(() => topLineObserver?.disconnect());

let handoffStatusPoll: number | undefined;
watch(
  () => [props.task.id, props.task.status, repo.handoffStatuses[props.task.id]?.state] as const,
  ([id, status, handoffState]) => {
    if (handoffStatusPoll) window.clearInterval(handoffStatusPoll);
    handoffStatusPoll = undefined;
    if ((status !== "active" && status !== "review") || handoffState !== "running") return;
    handoffStatusPoll = window.setInterval(() => void repo.refreshHandoffStatus(id), 3_000);
  },
  { immediate: true },
);
onUnmounted(() => {
  if (handoffStatusPoll) window.clearInterval(handoffStatusPoll);
});

watch(
  () => [props.task.id, props.task.status, repo.isRunning(props.task.id)] as const,
  ([id, status, running]) => {
    if (status === "active" && running) {
      void repo.refreshTaskChecks(id);
    }
    syncCardRemotePoll(id, status, running);
  },
);

/**
 * Optional glide (#0292): when this card mounted into its new column because
 * its status changed, seed a transform that puts it at its old position
 * (recorded before the source-card unmounted) and play it back to identity.
 * Deliberately decoupled from the existing shimmer — it only fires for a card
 * that genuinely moved, and only while the glide setting is on.
 */
onMounted(() => {
  if (!shouldGlide()) return;
  const origin = takeOrigin(props.task.id);
  const el = rootEl.value;
  if (!origin || !el) return;
  const dest = el.getBoundingClientRect();
  const dx = origin.left - dest.left;
  const dy = origin.top - dest.top;
  el.style.transformOrigin = "center";
  el.style.transform = `translate(${dx}px, ${dy}px)`;
  el.style.transition = "none";
  // Force a reflow so the seeded (inverted) transform is the "first" paint,
  // then play the transform to identity over the glide duration.
  void el.offsetWidth;
  el.style.transition = `transform ${GLIDE_DURATION_MS}ms ${GLIDE_EASING}`;
  el.style.transform = "translate(0, 0)";
  window.setTimeout(() => {
    el.style.transition = "";
    el.style.transform = "";
  }, GLIDE_DURATION_MS);
});

/** A card leaving its column (status changed) records its old position so the
 *  destination card can glide from it. Only when a transition for this very
 *  task is in flight and the glide is enabled. */
onBeforeUnmount(() => {
  if (!shouldGlide()) return;
  const el = rootEl.value;
  if (!el) return;
  recordOrigin(props.task.id, el.getBoundingClientRect());
});

/**
 * A running agent process can go silent (hung network call, dead stream)
 * without ever exiting, so `repo.isRunning()` alone can't tell "coding right
 * now" apart from "stuck." `now` ticks so the staleness check below stays
 * live without needing any store event to fire.
 *
 * #1018: only cards with genuinely time-dependent state get a timer. The old
 * code gave EVERY card a 15s interval, so a 500-task board ran ~500 timers,
 * all created at mount time and therefore all firing in the same tick — a
 * burst of hundreds of full card re-renders every 15 seconds, forever. An
 * idle/inbox/done card's copy cannot change with time, so it now has no timer
 * at all. Timers also stop while the document is hidden (the same tab may sit
 * in the background for days) and resync on return.
 */
const now = ref(Date.now());
let nowTimer: ReturnType<typeof setInterval> | undefined;

/** True when this card's visible state actually changes as time passes. */
function needsNowTick(): boolean {
  const t = props.task;
  const running = repo.isRunning(t.id);
  const integrating =
    t.status === "review" && integrationPipelineRole(repo.integration, t.id) === "active";
  // A running engineer can go silent (hung call, dead stream) with no event to
  // announce it, so any card with a live process needs the clock — that is a
  // handful of cards, never the whole board.
  const liveAgent = (t.status === "active" || t.status === "review") && running;
  // A queue hint counts down to the next probe; a handoff / done-error retry
  // has its own live countdown; checkpoint recovery can stall on a timer.
  const waiting =
    repo.isQueued(t.id) ||
    repo.handoffInFlight(t.id) ||
    (t.status === "review" && (!!repo.doneErrorFor(t.id) || repo.checkpointRecoveryFor(t.id)));
  return integrating || liveAgent || waiting;
}

function stopNowTimer(): void {
  if (nowTimer !== undefined) {
    clearInterval(nowTimer);
    nowTimer = undefined;
  }
}

function syncNowTimer(): void {
  stopNowTimer();
  if (document.visibilityState === "hidden") return;
  if (!needsNowTick()) return;
  now.value = Date.now();
  nowTimer = setInterval(() => {
    now.value = Date.now();
  }, 1_000);
}
function onCardVisibilityChange(): void {
  syncNowTimer();
  syncCardRemotePoll(props.task.id, props.task.status, repo.isRunning(props.task.id));
}
onMounted(() => {
  syncNowTimer();
  document.addEventListener("visibilitychange", onCardVisibilityChange);
});
watch(
  () =>
    [
      props.task.status,
      props.task.id,
      repo.integration?.active?.taskId,
      repo.integration?.queue,
      repo.integration?.parallel,
      repo.isRunning(props.task.id),
      repo.isQueued(props.task.id),
      repo.handoffInFlight(props.task.id),
      repo.doneErrorFor(props.task.id),
      repo.checkpointRecoveryFor(props.task.id),
      (repo.taskChecks[props.task.id] ?? []).some((r) => r.running),
      repo.taskRemoteActivity[props.task.id],
    ] as const,
  () => syncNowTimer(),
);
onUnmounted(() => {
  stopNowTimer();
  document.removeEventListener("visibilitychange", onCardVisibilityChange);
  stopCardRemotePoll();
});

/** The task's most recent agent activity timestamp, if known. */
function lastActivityFor(taskId: string): string | undefined {
  return firstValidActivityTimestamp(repo.agentActivityAt[taskId], repo.runningSince[taskId]);
}

/** Use the task's state time when activity telemetry and running start are unusable. */
function activityTipFor(taskId: string): string | null {
  const actualActivity = firstValidActivityTimestamp(
    repo.agentActivityAt[taskId],
    repo.runningSince[taskId],
  );
  return actualActivity
    ? agentLastActivityTip(actualActivity, Math.max(now.value, Date.now()))
    : stateElapsedTip(
        "In this state",
        props.task.id === taskId ? props.task.updated_at : null,
        Math.max(now.value, Date.now()),
      );
}

/** Diff stats for this task. */
const diffStats = computed(() => {
  return repo.diffStatsFor(props.task.id);
});

/** Load diff stats when card is rendered. */
onMounted(() => {
  // No branch means no diff — the server would only answer "noBranch".
  if (props.task.branch) void repo.loadDiffStats(props.task.id);
});

function onDragStart(e: DragEvent): void {
  if (!props.dragEnabled) return;
  const dt = e.dataTransfer;
  if (!dt) return;
  dt.effectAllowed = "move";
  dt.setData("text/plain", props.task.id);
  dragging.value = true;
  // dataTransfer's actual payload is unreadable by other columns until drop,
  // so share the dragged task via the store instead — that's what lets a
  // column show a valid/invalid cue while the drag is still in progress.
  repo.setDraggingTask(props.task);
}

function onDragEnd(): void {
  dragging.value = false;
  repo.setDraggingTask(null);
  window.dispatchEvent(new CustomEvent("repoos:board-dragend"));
}

/** Task whose dirty-worktree restart choice is awaiting an answer. */
const restartTask = ref<Task | null>(null);
const restartOverrideDependencies = ref(false);

interface CardAction {
  label: string;
  title: string;
  icon: string;
  variant: "start" | "pause" | "done" | "move" | "release";
}

const ACTIONS: Partial<Record<Task["status"], CardAction>> = {
  draft: {
    label: "Move to inbox",
    title: "Move this proposal into the work queue",
    icon: "M5 12h14m-6-6 6 6-6 6",
    variant: "move",
  },
  inbox: {
    label: "Move to ready",
    title: "Queue this task as ready to start",
    icon: "M5 12h14m-6-6 6 6-6 6",
    variant: "move",
  },
  ready: {
    label: "Start work",
    title: "Launch the engineer agent on this task",
    icon: "M8 5v14l11-7z",
    variant: "start",
  },
  review: {
    label: "Move to done",
    title: "Merge the branch, run repoos check, and mark the task done",
    icon: "M4 12l5 5L20 6",
    variant: "done",
  },
};

/** `active` bifurcates on repo.isRunning rather than status — see `action` below. */
const ACTIVE_PAUSE: CardAction = {
  label: "Pause work",
  title: "Stop the agent; the task stays active so you can resume it",
  icon: "M10 4H6v16h4zM18 4h-4v16h4z",
  variant: "pause",
};
const ACTIVE_RESTART: CardAction = {
  label: "Restart work",
  title: "Relaunch the agent on this task from where it left off",
  icon: "M8 5v14l11-7z",
  variant: "start",
};

const RELEASE_HOLD: CardAction = {
  label: "Release hold",
  title: "Clear the hold and allow normal task dispatch",
  icon: "M12 2v10m-6.4-6.4a9 9 0 1 0 12.8 0",
  variant: "release",
};

interface CardHint {
  label: string;
  title: string;
  cls: string;
  /** Full integrating copy for Status details (#0995); card `label` may be reordered. */
  fullLabel?: string;
  /** Last-activity or elapsed popover line when omitted from `label` (#1058). */
  activityTip?: string;
}

/** True once Move to done has been clicked and the close-out job for this
 *  task is enqueued or running in the integration pipeline (0207). The
 *  `/done` request itself resolves as soon as the job is queued — status
 *  stays `review` for the whole pipeline run — so this is the only signal
 *  that MTD was already triggered and shouldn't be offered again. */
const pipelineRole = computed(() => integrationPipelineRole(repo.integration, props.task.id));

const inPipeline = computed(() => pipelineRole.value !== null);

const pipelineStalled = computed(() =>
  integrationPipelineStalled(repo.integration, now.value, undefined, props.task.id),
);

const pipelineRecoverBusy = ref(false);

async function cancelStalledPipeline(): Promise<void> {
  if (pipelineRecoverBusy.value) return;
  pipelineRecoverBusy.value = true;
  try {
    await repo.cancelDone(props.task.id);
  } catch (err) {
    repo.onError(err);
  } finally {
    pipelineRecoverBusy.value = false;
  }
}

async function retryStalledPipeline(): Promise<void> {
  if (pipelineRecoverBusy.value) return;
  pipelineRecoverBusy.value = true;
  try {
    await repo.cancelDone(props.task.id);
    await repo.completeTask(props.task);
  } catch (err) {
    repo.onError(err);
  } finally {
    pipelineRecoverBusy.value = false;
  }
}

async function retryDone(): Promise<void> {
  if (!reviewReady.value || busy.value) return;
  busy.value = true;
  try {
    await repo.completeTask(props.task);
  } catch (err) {
    repo.onError(err);
  } finally {
    busy.value = false;
  }
}

async function keepReviewAndMerge(): Promise<void> {
  try {
    await repo.keepReviewAndMerge(props.task);
  } catch (err) {
    repo.onError(err);
  }
}

/** Live engineer evidence for card copy and interrupt guards (#1000). */
const activeEngineerEvidence = computed(() =>
  activeEngineerCardHint({
    taskId: props.task.id,
    // `now` only forces this to recompute. The stall decision uses the clock
    // at evaluation time so a heartbeat stamped between ticks is not "future"
    // relative to a 1s or 15s-stale tick (#1011).
    nowMs: Math.max(now.value, Date.now()),
    lastActivityAt: lastActivityFor(props.task.id),
    taskChecks: repo.taskChecks[props.task.id],
    remoteActivity: repo.taskRemoteActivity[props.task.id],
    resourceQueueMarkers: repo.resourceQueueMarkers,
    localCheckSlot: repo.localCheckSlotForTask(props.task.id, Math.max(now.value, Date.now())),
  }),
);

const sharedActiveStatus = computed(() => {
  const taskId = props.task.id;
  const evidence = activeEngineerEvidence.value;
  const remoteRun = repo.taskRemoteActivity[taskId]?.run ?? null;
  const quietAt = remoteRun?.lastProgressAt ?? lastActivityFor(taskId);
  const quietAtMs = quietAt ? Date.parse(quietAt) : Number.NaN;
  const checkRun = cardCheckRun.value;
  const checkSlot = repo.localCheckSlotForTask(taskId, Math.max(now.value, Date.now()));
  const status = repo.handoffStatuses[taskId];
  const handoffError = repo.handoffErrorFor(taskId);
  const needsInput = props.task.needsInput || !!handoffError;

  return resolveSharedTaskCardStatus({
    handoffInFlight: repo.handoffInFlight(taskId),
    handoffState: status?.state,
    handoffStale: status?.stale,
    handoffStep: status?.step ?? repo.handoffSteps[taskId],
    handoffRequested: props.task.pendingHandoff === true,
    checkInFlight: !!checkRun || !!checkSlot,
    remoteValidationInFlight: !!remoteRun && evidence.cls !== "tc-stuck",
    checkProgress: cardCheckProgressFields(checkRun),
    checkStartedAt: status?.startedAt ?? checkRun?.startedAt,
    checkSlotAgeMs: checkSlot?.ageMs,
    checkOutput: checkRun?.output,
    slowCheck: !!slowCheck.value,
    queued: repo.isQueued(taskId) || evidence.cls === "tc-queued",
    queuedLabel:
      evidence.cls === "tc-queued"
        ? evidence.label
        : repo.isQueued(taskId)
          ? agentQueuedHint(taskId).label
          : null,
    running: repo.isRunning(taskId),
    paused: repo.isPaused(taskId),
    needsInput,
    needsInputLabel: handoffError
      ? "checks failed"
      : needsInput
        ? needsInputStatusLabel(
            props.task.needsInputReason,
            (props.task.questions?.length ?? 0) > 0,
          )
        : null,
    pmWorking: repo.pmWorkingFor(taskId),
    stuckSignal: evidence.cls === "tc-stuck",
    quietForMs: Number.isFinite(quietAtMs)
      ? Math.max(0, Math.max(now.value, Date.now()) - quietAtMs)
      : null,
    nowMs: Math.max(now.value, Date.now()),
    remoteActivityLabel: evidence.label,
    codingLabel: evidence.cls === "tc-stuck" ? "Coding" : evidence.label,
  });
});

const activeActivityTip = computed(() => activityTipFor(props.task.id));

/** A live agent process that has gone silent past STUCK_SILENCE_MS, or the
 *  normal "coding" hint when it's still producing output. Check progress,
 *  remote validation, and queue waits suppress a false stuck label (#1000). */
function codingOrStuckHint(taskId: string): CardHint {
  const resolved = activeEngineerEvidence.value;
  const activityTip =
    resolved.cls === "tc-coding" ? (activityTipFor(taskId) ?? undefined) : undefined;
  return {
    label: resolved.label,
    title: resolved.title,
    cls: resolved.cls,
    activityTip,
  };
}

const agentInterruptBlocked = computed(() => {
  if (props.task.status !== "active" || !repo.isRunning(props.task.id)) return false;
  const evidence = activeEngineerEvidence.value;
  const mismatchOnly =
    !!repo.taskRemoteActivity[props.task.id]?.telemetryMismatch &&
    !(repo.taskChecks[props.task.id] ?? []).some((run) => run.running) &&
    !repo.taskRemoteActivity[props.task.id]?.run &&
    !repo.taskRemoteActivity[props.task.id]?.queue;
  // Pausing the engineer is safe during an unregistered host-lock mismatch;
  // starting/resuming remains blocked until the remote state is reconciled.
  return activeEngineerCardBlocksInterrupt(evidence) && !mismatchOnly;
});
const stalledCheck = computed(() => {
  const hint = activeEngineerEvidence.value;
  return hint.cls === "tc-stuck" && hint.label.startsWith("check stalled");
});
const cancelCheckBusy = ref(false);
/** Whether the cancel dialog is open (replaces native confirm()). */
const cancelCheckConfirmOpen = ref(false);
function askCancelStalledCheck(): void {
  if (cancelCheckBusy.value || !stalledCheck.value) return;
  cancelCheckConfirmOpen.value = true;
}
async function cancelStalledCheck(): Promise<void> {
  if (cancelCheckBusy.value || !stalledCheck.value) return;
  cancelCheckConfirmOpen.value = false;
  cancelCheckBusy.value = true;
  try {
    await repo.cancelStalledCheck(props.task.id);
  } catch (error) {
    repo.onError(error);
  } finally {
    cancelCheckBusy.value = false;
  }
}

const suppressAgentStuckHint = computed(
  () =>
    activeEngineerCardBlocksInterrupt(activeEngineerEvidence.value) &&
    (activeEngineerEvidence.value.cls !== "tc-stuck" ||
      activeEngineerEvidence.value.label.startsWith("check stalled") ||
      activeEngineerEvidence.value.label.startsWith("remote validation stalled") ||
      activeEngineerEvidence.value.label.includes("telemetry mismatch")),
);

/** An accepted start/send is waiting for a free maxConcurrentAgents slot —
 *  it will spawn on its own once a running agent exits. */
const QUEUED_HINT: CardHint = {
  label: "queued",
  title:
    "waiting for a free agent slot (maxConcurrentAgents) — will start automatically once one frees up",
  cls: "tc-queued",
};

function agentQueuedHint(taskId: string): CardHint {
  const meta = repo.queuedAgentMeta[taskId];
  if (meta?.reason === "pressure") {
    return {
      label: "queued · pressure",
      title: meta.detail,
      cls: "tc-queued",
    };
  }
  if (meta?.reason === "slot" && meta.detail) {
    return {
      label: "queued · agent slot",
      title: meta.detail,
      cls: "tc-queued",
    };
  }
  return QUEUED_HINT;
}

/** A PM run is live on this task (0381): the freeform flesh-out for a draft,
 *  or a PM chat turn. The same server-side registry backs both, so one hint
 *  serves them; only the title differs for drafts. */
const PM_WORKING_HINT: CardHint = {
  label: PM_WORKING_LABEL,
  title: "the PM agent is working on this task — open it to see the PM tab",
  cls: "tc-pm-working",
};

function needsInputHint(task: Task): CardHint {
  const hasQuestions = (task.questions?.length ?? 0) > 0;
  // The hover must carry the concrete failure when one was recorded — the
  // same text the drawer's Waiting-for-you card shows. The banner line is a
  // category ("The agent exited with an error."), so it is only the fallback.
  const detail = formatNeedsInputDetailForDisplay(
    task.needsInputReason,
    task.needsInputDetail,
    hasQuestions,
  );
  return {
    label: needsInputStatusLabel(task.needsInputReason, hasQuestions),
    title: detail ?? needsInputBannerText(task.needsInputReason, hasQuestions),
    cls: "tc-needs-input",
  };
}

/** The flag's detail line (#0804): the decision model's explanation on a
 *  human-step flag, or any other per-reason detail the drawer would show. */
const needsInputDetailLine = computed<string | null>(() => {
  const t = props.task;
  if (!needsInputSurfaces(t)) return null;
  const hasQuestions = (t.questions?.length ?? 0) > 0;
  const detail = formatNeedsInputDetailForDisplay(
    t.needsInputReason,
    t.needsInputDetail,
    hasQuestions,
  );
  return detail ? splitAgentFailureDetail(detail).summary : null;
});
const needsInputRawFailure = computed(() => {
  const detail = props.task.needsInputDetail;
  return detail ? splitAgentFailureDetail(detail).raw : null;
});
const needsInputDetailClamp = computed(() =>
  needsInputDetailUsesLineClamp(
    props.task.needsInputReason,
    props.task.needsInputDetail,
    (props.task.questions?.length ?? 0) > 0,
  ),
);

function cardHintUsesLineClamp(h: CardHint): boolean {
  return h.cls === "tc-moving" || h.cls === "tc-queued";
}

/** The last automatic review's actual outcome for this task, when one
 *  exists — null while no report has landed yet, or its state is
 *  unparseable. Distinct from `reviewFor(id)?.running`: that's whether a
 *  review is happening right now, this is what the last one concluded. */
const reviewVerdict = computed(() =>
  parseReviewVerdict(repo.reviewFor(props.task.id)?.report?.markdown),
);
/** Hidden while a close-out is queued or running (#1277): a refresh would start a review mid-close-out. */
const staleEvidenceOnly = computed(() => {
  const report = repo.reviewFor(props.task.id)?.report;
  return (
    props.task.status === "review" &&
    !integrationEvidencePromptHidden(repo.integration, props.task.id) &&
    // #1338: no "Stale evidence" prompt while a check is still running.
    !reviewChecksRunning.value &&
    report?.state === "ok" &&
    report.markdown.includes("STALE-EVIDENCE-ONLY")
  );
});
const refreshEvidenceBusy = ref(false);
async function refreshEvidenceFromCard(): Promise<void> {
  refreshEvidenceBusy.value = true;
  const result = await repo.refreshEvidence(props.task.id);
  refreshEvidenceBusy.value = false;
  if (!result.ok) repo.pushToast(result.error ?? "Evidence refresh failed", "error");
  else repo.pushToast("Evidence refreshed — run Review again", "success");
}
const awaitingFreshReview = computed(() => {
  const report = repo.reviewFor(props.task.id)?.report;
  return (
    props.task.status === "review" &&
    props.task.needsInputReason !== "review-failed" &&
    !inPipeline.value &&
    !repo.isRunning(props.task.id) &&
    !!report &&
    reportPredatesLatestHandoff(props.task, report.at)
  );
});

/** Review (or close-out) froze the feature worktree at the handoff commit. */
const worktreeFrozen = computed(
  () => props.task.status === "review" && !!props.task.worktreeReviewLock,
);

/** The three review substates: reviewing / coding / waiting for human. */
const hint = computed<CardHint | null>(() => {
  const t = props.task;
  const pmWorking = repo.pmWorkingFor(t.id);
  if (held.value) return null;
  // The freeform-create PM agent is fleshing this draft out right now
  // (0335) — a draft otherwise looks identical to an idle one. Guarded on
  // `draft` so the indicator disappears the moment the promotion lands,
  // even in the sub-second window before the server's pmFinished event.
  if (t.status === "draft" && pmWorking) {
    return {
      label: "PM is working",
      title: "the PM agent is fleshing out this draft — it moves to inbox when done",
      cls: "tc-pm-working",
    };
  }
  if (t.status === "review" && !t.needsInput) {
    const wait = localQueueHintForTask(repo.resourceQueueMarkers, t.id, new Date(now.value));
    if (wait) return { ...wait, cls: "tc-queued" };
  }
  if (t.status === "review") {
    const role = pipelineRole.value;
    const snap = repo.integration;
    if (role && snap) {
      const slow = slowCheck.value;
      if (role === "active") {
        // This card's own run, which may be validating alongside the head (#1275).
        const copy = integrationActiveCopy(snap, now.value, undefined, t.id);
        const fullLabel = slow && !copy.stalled ? `${copy.label} · slow` : copy.label;
        return {
          label: integrationProgressCardLabel(fullLabel),
          fullLabel,
          title: copy.stalled
            ? copy.title
            : slow
              ? "Close-out is taking longer than usual — focus the slow badge for timing details"
              : copy.title,
          cls: copy.stalled ? "tc-stuck" : "tc-moving",
          activityTip: copy.stalled
            ? undefined
            : (copy.elapsedTip ??
              stateElapsedTip("In this state", t.updated_at, now.value) ??
              undefined),
        };
      }
      const queued = integrationQueuedCopy(snap, t.id);
      if (queued) {
        return {
          label: queued.label,
          title: queued.title,
          cls: "tc-moving",
        };
      }
    }
    // #0834: a post-handoff checkpoint recovery is running — gate + delta
    // re-review before close-out resumes. More specific than "Reviewing…", so
    // it wins while the delta review runs; the task is mid-recovery, not idle.
    if (repo.checkpointRecoveryFor(t.id)) {
      return {
        label: "re-reviewing checkpoint…",
        title:
          "checkpoint commit(s) were added after handoff — RepoOS is re-running the handoff gate and a delta review, then close-out continues",
        cls: "tc-reviewing",
      };
    }
    if (repo.reviewFor(t.id)?.running) {
      return {
        label: REVIEWER_RUNNING_LABEL,
        title: "automatic review in progress",
        cls: "tc-reviewing",
      };
    }
    if (awaitingFreshReview.value) {
      return {
        label: AWAITING_FRESH_REVIEW_LABEL,
        title:
          "The visible report is from before the latest engineering handoff. Open the task to follow the new review or start it again if needed.",
        cls: "tc-reviewing",
      };
    }
    if (repo.isQueued(t.id)) return agentQueuedHint(t.id);
    if (repo.isRunning(t.id)) {
      return (
        autoRepairHint({
          task: t,
          running: true,
          lastActivity: lastActivityFor(t.id),
          now: now.value,
          suppressAgentStuck: suppressAgentStuckHint.value,
          activityFallback: activityTipFor(t.id) ?? undefined,
        }) ?? codingOrStuckHint(t.id)
      );
    }
    // A failed Move to done shows its own error banner below (DoneErrorCard)
    // — "review passed · ready to finish" right above it reads as
    // contradictory once that attempt already failed.
    if (repo.doneErrorFor(t.id)) return null;
    if (needsInputSurfaces(t)) return needsInputHint(t);
    // 0381: a PM chat run on a review task outranks the idle verdicts —
    // the PM is touching the task right now.
    if (pmWorking) return PM_WORKING_HINT;
    const lastReport = repo.reviewFor(t.id)?.report;
    if (lastReport?.state === "incomplete") {
      return {
        label: "review incomplete",
        title: "the reviewer stopped without a verdict — open the task and use Review again",
        cls: "tc-review-warn",
      };
    }
    // "Nothing is currently running" isn't the same claim as "the review
    // passed" — a task can sit here idle after a "needs some work" or "back
    // to the drawing board" verdict too (e.g. auto-bounce hit its round
    // cap). Only a green "good to go" verdict gets the ready-to-finish label.
    const v = reviewVerdict.value;
    if (v?.tone === "red") {
      return {
        label: "review: back to the drawing board",
        title: "the reviewer rejected this — open the task to see why",
        cls: "tc-review-bad",
      };
    }
    if (v?.tone === "amber") {
      return {
        label: "review: needs some work",
        title: "the reviewer found issues — open the task to see the report",
        cls: "tc-review-warn",
      };
    }
    if (v?.tone === "green") {
      if (!landable.value || !landable.value.landable || reviewChecksRunning.value) {
        const blocker = landableBlocker.value;
        const running =
          reviewChecksRunning.value ||
          /running|in progress/i.test(`${blocker?.label ?? ""} ${blocker?.detail ?? ""}`);
        return {
          label:
            !landable.value || running
              ? "review passed · checks running"
              : "review passed · checks failed",
          title: landableReason.value,
          cls: "tc-review-warn",
        };
      }
      return {
        label: "review passed · ready to finish",
        title: "review passed — approve and move to done to finish",
        cls: "tc-human",
      };
    }
    return null;
  }
  if (t.status === "active") {
    if (showCardCheckProgress.value) return null;
    const evidence = activeEngineerEvidence.value;
    // Check / remote / telemetry stalls outrank the generic "Coding" lifecycle
    // label while the engineer slot is still held (#1000). Pure agent silence
    // stays on the coding path when `running` is true (see task-card-stuck test).
    if (
      evidence.cls === "tc-stuck" &&
      (activeEngineerCardBlocksInterrupt(evidence) || evidence.label.startsWith("stuck · silent"))
    ) {
      return {
        label: evidence.label,
        title: evidence.title,
        cls: "tc-stuck",
      };
    }
    const lifecycle = sharedActiveStatus.value;
    if (lifecycle.kind === "checks") {
      return {
        label: lifecycle.label,
        title: "RepoOS is committing and running checks before moving this to review",
        cls: "tc-reviewing",
        activityTip: activeActivityTip.value ?? undefined,
      };
    }
    if (lifecycle.kind === "queued") {
      return { label: lifecycle.label, title: lifecycle.label, cls: "tc-queued" };
    }
    if (lifecycle.kind === "needs-input") {
      const error = repo.handoffErrorFor(t.id);
      if (error) return { label: "checks failed", title: error, cls: "tc-needs-input" };
      return needsInputHint(t);
    }
    if (lifecycle.kind === "stuck") {
      return {
        label: evidence.label,
        title: evidence.title,
        cls: "tc-stuck",
      };
    }
    if (lifecycle.kind === "coding") {
      const activityTip =
        evidence.cls === "tc-coding" ? (activityTipFor(t.id) ?? undefined) : undefined;
      return {
        label: lifecycle.label,
        title: evidence.title,
        cls: "tc-coding",
        activityTip,
      };
    }
    // 0381: the engineer is idle (paused) but the PM is chatting about this
    // task right now — that is the live thing happening.
    if (pmWorking) return PM_WORKING_HINT;
    if (repo.handoffErrorFor(t.id)) {
      return {
        label: "checks failed",
        title: repo.handoffErrorFor(t.id) ?? "handoff finalization failed",
        cls: "tc-needs-input",
      };
    }
    if (t.pendingHandoff) {
      return {
        label: "requested review",
        title: "agent requested review — RepoOS will finalize it when the turn ends",
        cls: "tc-human",
      };
    }
    if (lifecycle.kind === "paused") {
      return {
        label: lifecycle.label,
        title: "agent stopped — click Restart work to resume",
        cls: "tc-stalled",
      };
    }
  }
  // #0804: a ready/inbox task the start check (keyword or decision model)
  // flagged must show that on the card — the board otherwise looks idle and
  // the explanation the model produced is invisible.
  if (t.status === "ready" && repo.isStartWorkPending(t.id)) {
    return {
      label: STARTING_LABEL,
      title: "moving this task to active and launching the engineer",
      cls: "tc-starting",
    };
  }
  if (needsInputSurfaces(t)) return needsInputHint(t);
  // 0381: a PM chat run can touch a task in ANY status — ready, inbox,
  // even done. Without this the card would look idle while the PM works.
  if (pmWorking) return PM_WORKING_HINT;
  return null;
});

/** The auto-repair hint in flight for the error card below, or null when no
 *  covered retry is running — so the card's Fix button stays the explicit
 *  "only path" when the automatic retries have given up (#0385). */
const doneErrorRetryHint = computed(() =>
  autoRepairHint({
    task: props.task,
    running: repo.isRunning(props.task.id),
    lastActivity: lastActivityFor(props.task.id),
    now: now.value,
    suppressAgentStuck: suppressAgentStuckHint.value,
  }),
);

const cardDoneError = computed(() => {
  if (props.task.status !== "review") return null;
  return repo.doneErrorFor(props.task.id);
});

const doneErrorStale = computed(() => {
  if (!inPipeline.value || !cardDoneError.value) return false;
  const cutoff = closeOutFailureCutoff(props.task.id, repo.integration);
  return isStaleDoneError(cardDoneError.value.failedAt, cutoff);
});

const FIX_DISABLED_WHILE_CLOSE_OUT =
  "Close-out is running — wait for it to finish before sending to Debugger";

const BLOCK_AGENT_INTERRUPT =
  "A check or remote validation is in flight — wait for RepoOS to confirm it has ended before pausing or restarting the agent.";

const IN_PIPELINE: CardAction = {
  label: "Moving to done…",
  title: "Already queued for close-out — no further action needed",
  icon: "M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10zM12 6v6l4 2",
  variant: "done",
};

/** `task.status` alone can't tell paused from running once pausing no longer
 *  demotes to `ready` — the running-agent set (repo.isRunning) is the signal. */
const action = computed<CardAction | null>(() => {
  const t = props.task;
  if (held.value) return RELEASE_HOLD;
  if (t.assignee === "human") return null;
  if (
    t.status === "review" &&
    inPipeline.value &&
    !(pipelineRole.value === "active" && pipelineStalled.value)
  ) {
    return IN_PIPELINE;
  }
  if (awaitingFreshReview.value) return null;
  // A failed Move to done leaves its error banner + Fix button on the card
  // (below) — showing "Move to done" here too just invites clicking straight
  // back into the same failure. The task drawer keeps its own Move to done
  // button, so retrying is still one click away, just not from the card.
  if (t.status === "review" && repo.doneErrorFor(t.id)) return null;
  if (t.status === "active") {
    const lifecycle = sharedActiveStatus.value;
    if (lifecycle.action === "pause") return ACTIVE_PAUSE;
    if (lifecycle.action === "restart") return ACTIVE_RESTART;
    return null;
  }
  return ACTIONS[t.status] ?? null;
});

/** True when the task is genuinely waiting on the human: automatic review
 *  finished clean, the engineer is not coding/fixing, and no close-out job is
 *  queued. This is the "review passed clean" trigger (0270) that highlights
 *  the Move to done button and raises the card cue. It mirrors the
 *  `waiting-for-human` card state — every condition must hold, so the button
 *  is never highlighted while the review runs, the engineer works, or a
 *  close-out is in flight — and now also not when the last verdict was
 *  actually "needs some work" or "back to the drawing board": a task can
 *  sit idle in review after a bad verdict too (e.g. auto-bounce hit its
 *  round cap), and the ready-to-merge glow shouldn't claim otherwise. */
const reviewReady = computed(() => {
  const report = repo.reviewFor(props.task.id)?.report;
  return (
    props.task.status === "review" &&
    !inPipeline.value &&
    !repo.reviewFor(props.task.id)?.running &&
    !repo.isRunning(props.task.id) &&
    !awaitingFreshReview.value &&
    report?.state !== "incomplete" &&
    reviewVerdict.value?.tone === "green" &&
    landable.value?.landable === true &&
    !reviewChecksRunning.value
  );
});

/** Full-width footer colors retain the board's action/status language. */
const actionFooterClass = computed(() => {
  // A disabled footer (review still running, engineer still coding, close-out
  // in flight) must read as inert: dimmed, desaturated, no hover lift, and a
  // not-allowed cursor — matching the shared Button in the task drawer.
  const inert =
    " disabled:cursor-not-allowed disabled:opacity-50 disabled:saturate-50 disabled:hover:brightness-100";
  switch (action.value?.variant) {
    case "start":
      return (
        "border-[var(--cyan-dim)] bg-[var(--cyan-dim)] text-[var(--cyan)] hover:brightness-125" +
        inert
      );
    case "release":
    case "pause":
      return (
        "border-[var(--amber-tint)] bg-[var(--amber-tint)] text-[var(--amber)] hover:brightness-110" +
        inert
      );
    case "done":
      return reviewReady.value
        ? "border-[var(--green-border-tint)] bg-[var(--green-tint)] text-[var(--green)] hover:brightness-110" +
            inert
        : "border-border bg-[var(--panel)] text-[var(--txt-dim)] hover:border-[var(--border-bright)] hover:text-foreground" +
            inert;
    default:
      return (
        "border-border bg-[var(--panel)] text-[var(--txt-dim)] hover:border-[var(--border-bright)] hover:text-foreground" +
        inert
      );
  }
});

/** True when the action would relaunch the agent (fresh start or resume from pause). */
const isLaunchAction = computed(
  () =>
    !held.value &&
    (props.task.status === "ready" ||
      (props.task.status === "active" && !repo.isRunning(props.task.id))),
);

/** True when this fresh-done card still needs the human to acknowledge it (0278). */
const ackPending = computed(() => repo.needsAck(props.task));

/** Footer styling for the Acknowledge button — the same done-green language as
 *  the Move-to-done action footer, so it reads as a success-acknowledgement. */
const ackFooterClass =
  "border-[var(--green-border-tint)] bg-[var(--green-tint)] text-[var(--green)] hover:brightness-110";

function acknowledge(): void {
  repo.acknowledge(props.task.id);
}

/** True when this card was created by an AI flow whose creation completed and
 *  the human hasn't acknowledged it yet (0320). */
const createAckPending = computed(() => repo.needsCreateAck(props.task.id));

/** Footer styling for the AI-created Acknowledge button — violet, the app's
 *  AI/agent color, deliberately distinct from done-green (0278's ack), amber
 *  (needs-input/warnings), and cyan (start-work) so the states can't be confused. */
const createAckFooterClass =
  "border-[var(--violet-border-tint)] bg-[var(--violet-dim)] text-[var(--violet)] hover:brightness-110";

function acknowledgeCreate(): void {
  repo.acknowledgeCreate(props.task.id);
}

const startWorkPending = computed(() => repo.isStartWorkPending(props.task.id));

async function runAction(): Promise<void> {
  if (busy.value || (!held.value && startWorkPending.value) || !action.value) return;
  if (held.value) {
    busy.value = true;
    try {
      const result = await api<{ task: Task }>(
        `/api/tasks/${props.task.id}/unhold`,
        JSON_OPTS("POST", {}),
      );
      Object.assign(props.task, result.task);
    } catch (err) {
      repo.onError(err);
    } finally {
      busy.value = false;
    }
    return;
  }
  if (agentInterruptBlocked.value) return;
  if (props.task.status === "review" && repo.reviewFor(props.task.id)?.running) return;
  const overrideDependencies = isLaunchAction.value
    ? await confirmDependencyOverride(props.task.blockedBy)
    : false;
  if (props.task.blockedBy?.length && !overrideDependencies && isLaunchAction.value) return;
  // A dirty worktree means restarting would either resume prior work or
  // discard it — surface that choice instead of starting silently.
  if (isLaunchAction.value && props.task.git?.dirty) {
    restartTask.value = props.task;
    restartOverrideDependencies.value = overrideDependencies;
    return;
  }
  busy.value = true;
  try {
    switch (props.task.status) {
      case "draft":
        await repo.setStatus(props.task, "inbox");
        break;
      case "inbox":
        await repo.setStatus(props.task, "ready");
        break;
      case "ready":
        await repo.startWork(props.task, "resume", undefined, overrideDependencies);
        break;
      case "active":
        if (repo.isRunning(props.task.id)) await repo.pauseWork(props.task);
        else await repo.startWork(props.task, "resume", undefined, overrideDependencies);
        break;
      case "review":
        await repo.completeTask(props.task);
        break;
    }
  } catch (err) {
    // The dirty-checkout (0204/#0512) and worktree-changed-after-handoff
    // (#0598/#0834) guards pause here: the endpoint wrote their store record
    // before throwing, and the app-level CloseOutDialogs owner renders it, so
    // this card opens nothing itself (that used to stack a second overlay
    // over the board-drag and drawer paths). `busy` resets so the card is
    // usable.
    repo.onError(err);
  } finally {
    busy.value = false;
  }
}

function onCardHintClick(): void {
  const h = hint.value;
  if (!h) return;
  if (h.cls === "tc-queued") {
    void openTaskStatusDetails();
    return;
  }
  if (h.cls === "tc-coding" || h.cls === "tc-stuck") {
    void openAgent();
    return;
  }
  if (h.cls === "tc-pm-working") {
    void openPm();
    return;
  }
  // The yellow needs-input line is the card's failure surface: open the panel
  // on Status details, where the Waiting-for-you card carries the full reason.
  if (h.cls === "tc-needs-input") {
    void openTaskStatusDetails();
    return;
  }
  if (h.cls === "tc-moving") {
    void openTaskStatusDetails();
  }
}

function onNeedsInputDetailClick(): void {
  void openTaskStatusDetails();
}

/** Open Debug → Status details with the full close-out progress line (#0995). */
async function openTaskStatusDetails(): Promise<void> {
  await ui.openTask(props.task);
  ui.activeTab = "debug";
  ui.debugView = "status";
}

/** Open the drawer on the Agent tab to watch the live session. */
async function openAgent(): Promise<void> {
  await ui.openTask(props.task);
  ui.activeTab = "agent";
}

/** Open the drawer on the PM tab — where a live PM run's chat lives (0381). */
async function openPm(): Promise<void> {
  await ui.openTask(props.task);
  ui.activeTab = "pm";
}

/** Open the task panel and focus the error surface (0272): the card stays
 *  compact, so clicking the error on the card surfaces the full detail in the
 *  drawer instead of expanding inline. */
async function openPanelFromError(): Promise<void> {
  await ui.openTask(props.task);
  ui.activeTab = "details";
}

/** Open the task's own debugger (its Debug tab, Debugger view) after a task
 *  error's Fix is sent. */
async function openDebuggerFromError(): Promise<void> {
  await ui.openTask(props.task);
  ui.activeTab = "debug";
  ui.debugView = "debugger";
}
</script>

<template>
  <article
    ref="rootEl"
    :data-task-id="task.id"
    class="task-card group flex shrink-0 cursor-pointer flex-col overflow-hidden rounded-[13px] border border-border bg-[var(--panel)] text-foreground transition duration-150 hover:-translate-y-0.5 hover:border-[var(--border-bright)]"
    :class="{
      flash: repo.flashId === task.id,
      'kb-highlight': highlighted,
      'transition-success': repo.transitionState?.id === task.id,
      coding: repo.isRunning(task.id),
      'pm-working': repo.pmWorkingFor(task.id),
      reviewing: task.status === 'review' && !inPipeline && repo.reviewFor(task.id)?.running,
      'moving-to-done': task.status === 'review' && inPipeline,
      'waiting-for-human':
        task.assignee !== 'human' &&
        task.status === 'review' &&
        !inPipeline &&
        !awaitingFreshReview &&
        !repo.reviewFor(task.id)?.running &&
        !repo.isRunning(task.id),
      'review-ready': reviewReady,
      'needs-input': needsInputSurfaces(task),
      'done-needs-ack': ackPending,
      'ai-created-ack': createAckPending,
      hotfix: task.hotfix,
      'hotfix-done': task.hotfix && task.status === 'done',
      dragging,
      'has-action': !!action,
    }"
    :draggable="dragEnabled"
    @click="ui.openTask(task)"
    @dragstart="onDragStart"
    @dragend="onDragEnd"
  >
    <div class="flex min-w-0 flex-1 flex-col p-[13px]">
      <div ref="topLineEl" class="tc-top-line flex min-w-0 flex-nowrap items-center gap-x-[7px]">
        <span
          class="shrink-0 whitespace-nowrap font-mono text-[11px] font-bold tracking-[0.04em] text-[var(--txt-dim)]"
          >#{{ task.id }}</span
        >
        <span
          ref="typeChipEl"
          class="min-w-0 max-w-full truncate rounded-md border border-border bg-[var(--chip-bg)] px-2 py-[2px] font-mono text-[9.5px] text-[var(--txt-dim)]"
          :data-tip="task.type"
          >{{ typeLabel }}</span
        >
        <span
          v-if="!badgesBelow && task.status === 'review' && task.needsMerge"
          class="tc-merge min-w-0 truncate"
          title="branch drifted from main — move to done to sync and merge"
          >needs merge</span
        >
        <HotfixBadge
          v-if="!badgesBelow && task.hotfix"
          class="min-w-0 max-w-full truncate"
          :target="task.hotfixTarget"
          :branch="task.branch"
        />
        <span class="ml-auto flex shrink-0 items-center gap-[6px]">
          <button
            ref="agentTrigger"
            type="button"
            class="tc-agent-btn shrink-0"
            :class="{ open: agentPanelOpen }"
            :aria-expanded="agentPanelOpen"
            :aria-controls="agentTriggerControls"
            aria-haspopup="dialog"
            aria-label="Show or hide agent assignments for this task"
            data-test-id="task-card-agent-btn"
            @mouseenter="showAgentPreview"
            @mouseleave="scheduleAgentPreviewDismiss"
            @focus="showAgentPreview"
            @blur="scheduleAgentPreviewDismiss"
            @keydown.tab="onAgentTriggerTab"
            @keydown.escape="closeAgentPreviewToTrigger"
            @click.stop="openAgentAssignments"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
              <rect
                x="4.5"
                y="8"
                width="15"
                height="11"
                rx="3"
                stroke="currentColor"
                stroke-width="1.8"
              />
              <path d="M12 8V5.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
              <circle cx="12" cy="4.3" r="1.4" fill="currentColor" />
              <circle cx="9.6" cy="12.6" r="1.2" fill="currentColor" />
              <circle cx="14.4" cy="12.6" r="1.2" fill="currentColor" />
              <path
                d="M9.2 15.7h5.6"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
              />
            </svg>
          </button>
          <span
            class="shrink-0 whitespace-nowrap rounded-[5px] px-[6px] py-[2px] font-mono text-[9px] font-bold"
            :class="task.priority"
            >{{ task.priority }}</span
          >
        </span>
      </div>

      <h3 class="mt-[11px] line-clamp-2 break-words text-[13px] font-semibold leading-[1.4]">
        {{ task.title }}
      </h3>

      <div class="mt-[11px] flex flex-wrap items-center gap-[6px]">
        <span
          v-if="badgesBelow && task.status === 'review' && task.needsMerge"
          class="tc-merge"
          title="branch drifted from main — move to done to sync and merge"
          >needs merge</span
        >
        <HotfixBadge
          v-if="badgesBelow && task.hotfix"
          :target="task.hotfixTarget"
          :branch="task.branch"
        />
        <span
          v-if="taskAreaChips.length || task.area"
          class="tc-area-chip rounded-md border border-border bg-[var(--chip-bg)] px-2 py-[2px] font-mono text-[9.5px] text-[var(--txt-dim)]"
          >{{ taskAreaChips.length ? taskAreaChips.join(" ") : task.area }}</span
        >
        <DependencyChip v-for="blocker in task.blockedBy" :key="blocker.id" :blocker="blocker" />
        <span v-if="task.assignee === 'human'" class="tc-human-chip">
          <User class="tc-human-chip-icon" aria-hidden="true" />{{ task.assignedTo || "human" }}
        </span>
        <span
          v-if="held"
          class="tc-held"
          tabindex="0"
          role="img"
          :aria-label="
            task.holdUntil
              ? `Task held until ${new Date(task.holdUntil).toLocaleDateString()}`
              : 'Task held — automation will not start it'
          "
          :data-tip="`Held${task.holdReason ? ` — ${task.holdReason}` : ''}${task.holdBy ? ` by ${task.holdBy}` : ''}${task.holdUntil ? ` · auto-releases ${task.holdUntil}` : ''}.`"
          @click.stop
        >
          <Clock3 class="tc-held-icon" aria-hidden="true" />Held<span
            v-if="task.holdUntil"
            class="tc-held-until"
          >
            · until
            {{
              new Date(task.holdUntil).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              })
            }}</span
          >
        </span>
        <span
          v-if="diffStats && diffStats.filesChanged > 0"
          class="tc-file-chip"
          :title="`${diffStats.filesChanged} files, +${diffStats.additions} −${diffStats.deletions}`"
        >
          <FileText class="tc-file-chip-icon" aria-hidden="true" />{{ diffStats.filesChanged }}
        </span>
        <span
          v-if="worktreeFrozen"
          class="tc-lock ml-auto"
          tabindex="0"
          role="img"
          aria-label="Worktree locked while in review"
          data-tip="Code locked on purpose. This task is in review, so its worktree is frozen at the handoff commit — that way what was reviewed is exactly what lands. To change code, send it back to the engineer (or discard post-handoff edits) first."
          @click.stop
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
            <rect
              x="5"
              y="10.5"
              width="14"
              height="9.5"
              rx="2.2"
              stroke="currentColor"
              stroke-width="1.8"
            />
            <path
              d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
            />
          </svg>
        </span>
        <div
          v-if="showCardCheckProgress"
          class="task-card-check-progress-tip"
          :data-tip="activeActivityTip ?? undefined"
          :data-touch-tip="activeActivityTip ? '' : undefined"
          :tabindex="activeActivityTip ? 0 : undefined"
        >
          <ChecksProgressDisplay
            class="task-card-check-progress"
            variant="card"
            test-id="task-card-check-progress"
            :progress="cardChecksDisplay.progress"
            :elapsed="cardChecksDisplay.elapsed"
            :reused="cardChecksDisplay.reused"
            :slow="cardChecksDisplay.slow"
            :stale="cardChecksDisplay.stale"
            :handoff-step="cardChecksDisplay.handoffStep"
            :status-line="props.task.status === 'active' ? sharedActiveStatus.label : null"
          />
        </div>
        <Teleport to="body">
          <div
            v-if="agentPreviewOpen"
            :id="agentPreviewId"
            class="tc-agent-preview"
            :style="agentPreviewStyle"
            role="dialog"
            aria-label="Task agent assignments preview"
            data-test-id="task-agent-preview"
            data-overlay-layer="floating"
            @mouseenter="clearAgentPreviewDismiss"
            @mouseleave="scheduleAgentPreviewDismiss"
            @focusin="clearAgentPreviewDismiss"
            @focusout="scheduleAgentPreviewDismiss"
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">Role</th>
                  <th scope="col">Agent</th>
                  <th scope="col">Model</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(a, i) in agentAssignments"
                  :key="a.key"
                  class="tc-agent-preview-row"
                  tabindex="0"
                  role="button"
                  :aria-label="`${a.key === 'engineer' ? 'Engineer' : a.key === 'reviewer' ? 'Reviewer' : 'PM'}: ${a.cli}, ${a.model}. Open agent editor.`"
                  :data-test-id="`task-agent-preview-row-${a.key}`"
                  @click="openPreviewAssignment(a)"
                  @keydown.enter.prevent="openPreviewAssignment(a)"
                  @keydown.space.prevent="openPreviewAssignment(a)"
                  @keydown.tab="onPreviewRowTab($event, i)"
                  @keydown.escape="closeAgentPreviewToTrigger"
                >
                  <th scope="row">
                    {{
                      a.key === "engineer" ? "Engineer" : a.key === "reviewer" ? "Reviewer" : "PM"
                    }}
                  </th>
                  <td>{{ a.cli }}</td>
                  <td>{{ a.model }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </Teleport>
      </div>

      <div v-if="hint" class="mt-[13px]">
        <span
          class="tc-hint"
          data-test-id="task-card-agent-hint"
          :class="[hint.cls, cardHintUsesLineClamp(hint) ? 'tc-hint--progress-clamp' : '']"
          :data-tip="cardHintDataTip(hint.title, hint.activityTip)"
          :data-touch-tip="hint.activityTip ? '' : undefined"
          tabindex="0"
          role="button"
          @click.stop="onCardHintClick"
          @keydown.enter.stop="onCardHintClick"
          @keydown.space.prevent.stop="onCardHintClick"
        >
          <ActivityIndicator v-if="hint.cls === 'tc-coding'" />
          <ActivityIndicator v-else-if="hint.cls === 'tc-pm-working'" activity="agent" />
          <ActivityIndicator
            v-else-if="hint.cls === 'tc-reviewing'"
            variant="reviewing"
            label="Reviewing…"
          />
          <span
            v-else-if="hint.cls === 'tc-needs-input'"
            class="tc-needs-input-icon"
            aria-hidden="true"
            >!</span
          >
          <ActivityIndicator v-else-if="hint.cls === 'tc-starting'" :label="STARTING_LABEL" />
          <ActivityIndicator v-else-if="hint.cls === 'tc-moving'" label="Integrating…" />
          {{ hint.label }}
          <span
            v-if="pipelineStalled && pipelineRole === 'active' && hint.cls === 'tc-stuck'"
            class="tc-pipeline-recover"
          >
            <button
              type="button"
              class="tc-pipeline-recover-btn"
              data-test-id="task-card-pipeline-cancel"
              :disabled="pipelineRecoverBusy"
              @click.stop="cancelStalledPipeline"
            >
              Cancel
            </button>
            <button
              type="button"
              class="tc-pipeline-recover-btn primary"
              data-test-id="task-card-pipeline-retry"
              :disabled="pipelineRecoverBusy"
              @click.stop="retryStalledPipeline"
            >
              {{ pipelineRecoverBusy ? "Working…" : "Retry" }}
            </button>
          </span>
          <span
            v-if="slowCheck && (hint.cls === 'tc-reviewing' || hint.cls === 'tc-moving')"
            class="tc-slow-badge"
            data-test-id="task-card-slow"
            tabindex="0"
            :aria-label="`Slow check. ${slowCheck.detail}`"
            :data-tip="slowCheck.detail"
          >
            slow
          </span>
        </span>
        <button
          v-if="needsInputDetailLine"
          type="button"
          class="tc-needs-detail"
          data-test-id="task-card-needs-input-detail"
          :aria-label="`${needsInputDetailLine}. Open Status details.`"
          @click.stop="onNeedsInputDetailClick"
          @keydown.enter.stop.prevent="onNeedsInputDetailClick"
          @keydown.space.prevent.stop="onNeedsInputDetailClick"
        >
          <span
            class="tc-needs-detail-text"
            :class="{ 'tc-needs-detail-text--clamp': needsInputDetailClamp }"
            >{{ needsInputDetailLine }}</span
          >
        </button>
        <details v-if="needsInputRawFailure" class="tc-agent-failure-raw" @click.stop>
          <summary>Raw CLI error</summary>
          <pre>{{ needsInputRawFailure }}</pre>
        </details>
      </div>
    </div>

    <!-- A full-width, unframed assignment table. The robot opens it; each
         row opens the same agent/model picker used everywhere else. -->
    <transition name="tc-agent-panel">
      <div
        v-if="agentPanelOpen"
        :id="`task-agent-panel-${task.id}`"
        class="tc-agent-panel"
        @click.stop="armAgentPanelTimer"
        @mouseenter="armAgentPanelTimer"
        @mousemove="armAgentPanelTimer"
        @focusin="armAgentPanelTimer"
      >
        <button
          v-for="a in agentAssignments"
          :key="a.key"
          type="button"
          class="tc-agent-row"
          :title="`${a.label}: ${a.cli} · ${a.model}`"
          @click.stop="openAssignmentModal(a)"
        >
          <span class="tc-agent-role">{{ a.label }}</span>
          <span class="tc-agent-cli">{{ a.cli }}</span>
          <span class="tc-agent-model">{{ a.model }}</span>
        </button>
      </div>
    </transition>

    <div
      v-if="action || cardDoneError || staleEvidenceOnly || stalledCheck"
      data-test-id="task-card-action-footer"
      class="tc-foot tc-actions tc-card-footer !ml-0 w-full"
    >
      <button
        v-if="action"
        class="tc-card-footer-action flex w-full items-center justify-center gap-2 border-t px-4 py-[11px] font-mono text-xs font-semibold transition duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--border-bright)]"
        :class="[actionFooterClass, reviewReady ? 'review-ready' : '']"
        :disabled="
          busy ||
          (!held &&
            (startWorkPending ||
              inPipeline ||
              agentInterruptBlocked ||
              (task.status === 'review' &&
                (repo.reviewFor(task.id)?.running ||
                  repo.isRunning(task.id) ||
                  !landable?.landable ||
                  reviewChecksRunning))))
        "
        :title="
          held
            ? action.title
            : agentInterruptBlocked
              ? BLOCK_AGENT_INTERRUPT
              : inPipeline
                ? action.title
                : task.status === 'review' && repo.reviewFor(task.id)?.running
                  ? 'Waiting for automatic review to finish.'
                  : task.status === 'review' && repo.isRunning(task.id)
                    ? 'The engineer is still coding; Move to done becomes available when the turn ends.'
                    : task.status === 'review' && !landable?.landable
                      ? landableReason
                      : task.status === 'review' && reviewChecksRunning
                        ? 'Checks are still running.'
                        : action.title
        "
        @click.stop="runAction"
      >
        <ActivityIndicator v-if="startWorkPending && task.status === 'ready'" label="Starting…" />
        <svg v-else aria-hidden="true" viewBox="0 0 24 24" fill="none" class="size-4">
          <path
            :d="action.icon"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        {{
          !held && startWorkPending && task.status === "ready"
            ? "Starting…"
            : busy
              ? "Working…"
              : action?.label
        }}
      </button>
      <button
        v-if="stalledCheck"
        type="button"
        data-test-id="task-card-cancel-stalled-check"
        class="tc-card-footer-action flex w-full items-center justify-center gap-2 border-t px-4 py-[9px] font-mono text-xs font-semibold text-[var(--amber)] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--border-bright)]"
        :disabled="cancelCheckBusy || busy"
        title="Explicitly cancel this stalled check; RepoOS verifies process exit before enabling pause or restart."
        @click.stop="askCancelStalledCheck"
      >
        {{ cancelCheckBusy ? "Cancelling check…" : "Cancel stalled check" }}
      </button>
      <div v-if="staleEvidenceOnly" class="w-full border-t border-[var(--border)] p-2">
        <p class="px-2 pb-2 text-center font-mono text-[10px] text-[var(--txt-dim)]">
          Stale evidence
        </p>
        <button
          type="button"
          data-test-id="task-card-refresh-evidence"
          class="tc-card-footer-action flex w-full items-center justify-center gap-2 rounded-md border px-4 py-[9px] font-mono text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--border-bright)]"
          :disabled="
            refreshEvidenceBusy || repo.isRunning(task.id) || repo.reviewFor(task.id)?.running
          "
          @click.stop="refreshEvidenceFromCard"
        >
          {{ refreshEvidenceBusy ? "Refreshing evidence…" : "Refresh evidence" }}
        </button>
      </div>
      <DoneErrorCard
        v-if="cardDoneError"
        class="tc-done-error"
        :message="cardDoneError.message"
        :step="cardDoneError.step"
        :conflicts="cardDoneError.conflicts"
        :detail="cardDoneError.detail"
        :log-path="cardDoneError.logPath"
        :hint="cardDoneError.hint"
        :failed-at="cardDoneError.failedAt"
        :tldr="cardDoneError.tldr"
        :summary="cardDoneError.summary"
        :action="cardDoneError.action"
        :tldr-diagnosing="!cardDoneError.tldr && repo.debugTldrWorkingFor(task.id)"
        :retry-hint="doneErrorRetryHint"
        :stale="doneErrorStale"
        :can-retry="reviewReady && !busy"
        :main-changed-since-failure="cardDoneError.mainChangedSinceFailure"
        :fix-disabled="inPipeline"
        :fix-disabled-title="FIX_DISABLED_WHILE_CLOSE_OUT"
        :task-id="task.id"
        :task-title="task.title"
        @open-panel="openPanelFromError"
        @open-debugger="openDebuggerFromError"
        @dismiss="repo.dismissDoneError(task.id)"
        @refresh-install-retry="repo.refreshInstallAndRetryIntegration(task.id)"
        @keep-review-and-merge="keepReviewAndMerge"
        @retry="retryDone"
        @click.stop
      />
    </div>
    <!-- Fresh-done acknowledgement (0278): a steady Acknowledge footer that
         clears the persistent highlight. Done cards have no move action, so
         this footer only appears for unacked fresh-done tasks. -->
    <div v-else-if="ackPending" class="tc-foot tc-actions !ml-0 w-full">
      <button
        class="flex w-full items-center justify-center gap-2 border-t px-4 py-[11px] font-mono text-xs font-semibold transition duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--border-bright)]"
        :class="ackFooterClass"
        title="Acknowledge this task is done — clears the highlight"
        @click.stop="acknowledge"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" class="size-4">
          <path
            d="M4 12l5 5L20 6"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        Acknowledge
      </button>
    </div>
    <!-- AI-created acknowledgement (0320): a persistent violet footer on a card
         the PM agent just finished creating, clearing on click. Unlike the
         done-ack footer above, this renders IN ADDITION to the action footer —
         the card lands in inbox/ready, which already has a move/start action —
         so it starts its own v-if chain rather than joining that one. -->
    <div v-if="createAckPending" class="tc-foot tc-actions !ml-0 w-full">
      <button
        class="ai-created-ack flex w-full items-center justify-center gap-2 border-t px-4 py-[11px] font-mono text-xs font-semibold transition duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--border-bright)]"
        :class="createAckFooterClass"
        title="Acknowledge this AI-created task — clears the highlight"
        @click.stop="acknowledgeCreate"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" class="size-4">
          <path
            d="M4 12l5 5L20 6"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        Acknowledge
      </button>
    </div>
    <ConfirmDialog
      :open="cancelCheckConfirmOpen"
      :title="`Cancel the stalled check for task #${task.id}?`"
      confirm-label="Cancel check"
      @update:open="(v) => (cancelCheckConfirmOpen = v)"
      @confirm="cancelStalledCheck"
    >
      RepoOS will verify it has stopped before allowing a restart.
    </ConfirmDialog>
  </article>

  <RestartTaskDialog
    :task="restartTask"
    :override-dependencies="restartOverrideDependencies"
    @close="
      () => {
        restartTask = null;
        restartOverrideDependencies = false;
      }
    "
  />
  <AgentModelModal
    :open="assignmentModalOpen"
    :cli-options="assignmentCliOptions"
    :model-options="assignmentModelOptions"
    :cli="assignmentModalCli"
    :model="assignmentModalModel"
    :memory-key="`task:${task.id}:${assignmentModalRole ?? 'agent'}`"
    @update:open="(value) => (assignmentModalOpen = value)"
    @update:cli="onAssignmentCli"
    @update:model="onAssignmentModel"
  />
</template>
