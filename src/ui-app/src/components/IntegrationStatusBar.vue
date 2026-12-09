<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { ChevronDown, ChevronUp } from "lucide-vue-next";
import { useRepoStore } from "../stores/repo";
import { useUiStore } from "../stores/ui";
import { useNoticesStore } from "../stores/notices";
import { formatDuration } from "../lib/time";
import {
  integrationActiveCopy,
  integrationBarActiveTitle,
  integrationCountdownLabel,
  integrationMedianChip,
  integrationMedianDuration,
  integrationPipelineStalled,
  integrationStageLabel,
  INTEGRATION_NO_MEDIAN_COPY,
  INTEGRATION_TIMER_INSTRUCTION,
} from "../lib/integration-pipeline-ui";
import { fileCheckSetupTask, isGenuinelyEmptyPlan } from "../lib/check-setup";
import { api } from "../api";
import {
  INTEGRATION_STAGES,
  type CheckPlanStep,
  type IntegrationPipelineSnapshot,
  type IntegrationStage,
  type Task,
} from "../types";

/** Grace period the expanded bar stays open once the pipeline is idle
 *  (nothing active, nothing queued) before it folds itself back to a strip. */
const AUTO_COLLAPSE_MS = 10_000;

const repo = useRepoStore();
const { integration } = storeToRefs(repo);
const ui = useUiStore();
const notices = useNoticesStore();

/** True when the bar is folded to a thin strip (persisted across reloads).
 *  Lives in the ui store, not a local ref, so "Move to done" can expand it
 *  from the task drawer. */
const collapsed = computed<boolean>({
  get: () => ui.integrationBarCollapsed,
  set: (v) => ui.setIntegrationBarCollapsed(v),
});

const snapshot = computed<IntegrationPipelineSnapshot | null>(() => integration.value ?? null);
const idle = computed(() => snapshot.value === null || snapshot.value.empty);
const active = computed(() => snapshot.value?.active ?? null);
const queue = computed(() => snapshot.value?.queue ?? []);
/** Jobs validating alongside the head (#1275): running, so listed apart from the queue. */
const parallel = computed(() => snapshot.value?.parallel ?? []);

/** Queue row/segment — hidden on failure (idle/failed copy unchanged per spec). */
const showQueue = computed(() => queue.value.length > 0 && !active.value?.failed);
const showParallel = computed(() => parallel.value.length > 0 && !active.value?.failed);

// ── Stage hover pane (#0460) ───────────────────────────────────────────────
// The bar's stage explanations used to be native `title` tooltips, which are
// plain-text and unstyled. They now render in a themed pane teleported to
// <body> (the bar's stacking context would otherwise trap it) and anchored
// directly above the bar, centred on it so moving between adjacent stages
// doesn't make the pane jump.
const barEl = ref<HTMLElement | null>(null);
const hoveredStage = ref<IntegrationStage | null>(null);
const paneStyle = ref<Record<string, string>>({});

/** Position the pane just above the bar, clamped into the viewport. */
function positionPane(): void {
  const rect = barEl.value?.getBoundingClientRect();
  if (!rect || typeof window === "undefined") return;
  const maxW = Math.max(0, Math.min(window.innerWidth * 0.8, window.innerWidth - 28));
  const minW = Math.min(rect.width, maxW);
  const gap = 10;
  const half = maxW / 2;
  const centre = Math.min(
    Math.max(rect.left + rect.width / 2, half + 14),
    window.innerWidth - half - 14,
  );
  paneStyle.value = {
    left: `${centre}px`,
    bottom: `${window.innerHeight - rect.top + gap}px`,
    minWidth: `${minW}px`,
    maxWidth: `${maxW}px`,
  };
}

function showStagePane(stage: IntegrationStage): void {
  hoveredStage.value = stage;
  positionPane();
}

function hideStagePane(): void {
  hoveredStage.value = null;
}

function onWindowResize(): void {
  if (hoveredStage.value) positionPane();
}

// The stage row can unmount (pipeline drains, bar folds) without emitting a
// mouseleave, which would leave a stale pane pinned to the screen.
watch([active, collapsed], () => {
  if (!active.value || collapsed.value) {
    hoveredStage.value = null;
    timerTipOpen.value = false;
  }
});

// ── Live stopwatch ─────────────────────────────────────────────────────────
// Ticks once a second only while a job is actually integrating (not failed),
// so an idle bar isn't running a pointless interval.
const now = ref(Date.now());
let clockTimer: ReturnType<typeof setInterval> | null = null;

function syncClock(): void {
  const running = !!active.value && !active.value.failed;
  if (running && clockTimer === null) {
    now.value = Date.now();
    clockTimer = setInterval(() => (now.value = Date.now()), 1000);
  } else if (!running && clockTimer !== null) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
}

/** Elapsed wall-clock time the active job has been integrating, or "". */
const elapsed = computed(() => {
  const startedAt = active.value?.startedAt;
  if (!startedAt || active.value?.failed) return "";
  const ms = now.value - new Date(startedAt).getTime();
  return Number.isNaN(ms) ? "" : formatDuration(ms);
});

// ── Median timer + countdown (#0814) ───────────────────────────────────────
// The chip counts up by default. Hovering/focusing it explains the median of
// the last 15 timed close-outs; clicking switches to a countdown from that
// median (clearly italic and prefixed T-), so "how long is normal?" is one
// glance away without changing the default elapsed readout.
const timerHistory = computed(() => integrationMedianDuration(notices.closeOutOutcomes));
/** Line 1 of the tooltip, as a chip: `Median 2m 25s · 15 runs`. */
const timerTipChip = computed(() => integrationMedianChip(notices.closeOutOutcomes));
/** Line 2: the click instruction, or why there is no median yet (#0819). */
const timerTipLine = computed(() =>
  timerHistory.value ? INTEGRATION_TIMER_INSTRUCTION : INTEGRATION_NO_MEDIAN_COPY,
);
/** Screen-reader text: the rich pane's two lines flattened into one string. */
const timerTipAria = computed(() => `${timerTipChip.value}. ${timerTipLine.value}`);
const timerCountdown = ref(false);

// ── Timer tooltip (#0819) ──────────────────────────────────────────────────
// The global plain-text `data-tip` cannot render the chip + fainter italic
// instruction the timer deserves, so this is a small teleported pane anchored
// above the chip itself (the bar's stacking context would trap a fixed child).
const timerTipOpen = ref(false);
const timerTipStyle = ref<Record<string, string>>({});

function showTimerTip(event: MouseEvent | FocusEvent): void {
  const el = event.currentTarget as HTMLElement | null;
  const rect = el?.getBoundingClientRect();
  if (!rect || typeof window === "undefined") return;
  const width = 360;
  const center = rect.left + rect.width / 2;
  const left = Math.max(12, Math.min(center - width / 2, window.innerWidth - width - 12));
  timerTipStyle.value = {
    left: `${left}px`,
    bottom: `${window.innerHeight - rect.top + 10}px`,
    width: `${width}px`,
  };
  timerTipOpen.value = true;
}

function hideTimerTip(): void {
  timerTipOpen.value = false;
}

watch(timerHistory, (history) => {
  if (!history) timerCountdown.value = false;
});

function toggleTimerMode(event?: MouseEvent): void {
  // A click/tap shows the rich tooltip as well as toggling the countdown
  // (#0819): touch users get the median explanation, and the handoff capture's
  // click step is what makes the two-line pane visible in the PNG. Hover and
  // focus still open it without changing the readout.
  if (event) showTimerTip(event);
  if (!timerHistory.value) return;
  timerCountdown.value = !timerCountdown.value;
}

/** The chip's text: elapsed time, or T-remaining when countdown mode is on. */
const timerText = computed(() => {
  const history = timerHistory.value;
  if (timerCountdown.value && history) {
    const startedAt = active.value?.startedAt;
    if (!startedAt) return "";
    const ms = now.value - new Date(startedAt).getTime();
    if (Number.isNaN(ms)) return "";
    return integrationCountdownLabel(ms, history.medianMs);
  }
  return elapsed.value;
});

// ── Auto-minimise when idle ────────────────────────────────────────────────
// Keep the bar folded to a strip whenever nothing is going through it. If the
// user expands it (or a close-out just drained), leave it open for
// AUTO_COLLAPSE_MS then fold it again — unless something starts integrating,
// which cancels the fold and keeps it visible.
let collapseTimer: ReturnType<typeof setTimeout> | null = null;

function cancelAutoCollapse(): void {
  if (collapseTimer !== null) {
    clearTimeout(collapseTimer);
    collapseTimer = null;
  }
}

function scheduleAutoCollapse(): void {
  cancelAutoCollapse();
  collapseTimer = setTimeout(() => {
    collapseTimer = null;
    if (idle.value) collapsed.value = true;
  }, AUTO_COLLAPSE_MS);
}

watch(
  [idle, collapsed],
  ([isIdle, isCollapsed]) => {
    syncClock();
    if (!isIdle) {
      cancelAutoCollapse(); // something's integrating/queued — keep it open
    } else if (!isCollapsed) {
      scheduleAutoCollapse(); // idle + expanded — fold after the grace period
    } else {
      cancelAutoCollapse();
    }
  },
  { immediate: true },
);

onMounted(() => {
  // Minimised by default when there's nothing to show.
  if (idle.value) collapsed.value = true;
  syncClock();
  window.addEventListener("resize", onWindowResize);
});

onUnmounted(() => {
  if (clockTimer !== null) clearInterval(clockTimer);
  cancelAutoCollapse();
  window.removeEventListener("resize", onWindowResize);
});

/** Index of the current stage within INTEGRATION_STAGES, or -1. */
const currentIndex = computed(() => {
  const s = active.value?.stage;
  if (!s) return -1;
  const i = INTEGRATION_STAGES.indexOf(s);
  return i;
});

/** The failed stage index (the stage that turned red), or -1 when not failed. */
const failedIndex = computed(() => {
  if (!active.value?.failed) return -1;
  // A failure is pinned to the stage being run at the time; fall back to the
  // current index if the stage never resolved.
  return currentIndex.value;
});

function retry(): void {
  if (!active.value) return;
  repo.retryIntegration(active.value.taskId).catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    repo.pushToast(message, "error");
  });
}

const pipelineStalled = computed(() => integrationPipelineStalled(snapshot.value, now.value));

const activeBarTitle = computed(() => {
  const snap = snapshot.value;
  if (!snap?.active || snap.active.failed) return "";
  if (pipelineStalled.value) {
    return integrationActiveCopy(snap, now.value).label;
  }
  return integrationBarActiveTitle(snap, now.value);
});

const pipelineRecoverBusy = ref(false);

async function cancelStalledPipeline(): Promise<void> {
  const id = active.value?.taskId;
  if (!id || pipelineRecoverBusy.value) return;
  pipelineRecoverBusy.value = true;
  try {
    await repo.cancelDone(id);
  } catch (err) {
    repo.onError(err);
  } finally {
    pipelineRecoverBusy.value = false;
  }
}

async function retryStalledPipeline(): Promise<void> {
  const id = active.value?.taskId;
  const task = id ? repo.tasks.find((t) => t.id === id) : undefined;
  if (!id || !task || pipelineRecoverBusy.value) return;
  pipelineRecoverBusy.value = true;
  try {
    await repo.cancelDone(id);
    await repo.completeTask(task);
  } catch (err) {
    repo.onError(err);
  } finally {
    pipelineRecoverBusy.value = false;
  }
}

/**
 * What each of the pipeline's fixed orchestrator stages does, shown in the
 * stage's hover pane (#0460) so the bar isn't a black box. Worded stack-
 * neutrally: the same text has to read correctly for a Go, Rust or Android
 * repo, so it never names RepoOS's own `tsc`/asset pipeline. The `check` stage
 * is different — it runs the repo's declared plan, so its pane text is built
 * from `repoos.toml` (see `checkTooltip`) rather than a fixed string. Order
 * matches INTEGRATION_STAGES.
 */
const STAGE_INFO: Record<string, string> = {
  sync: "Syncing: fast-forwarding the task's branch onto the latest main before validating, so it's tested against current main, not a stale base.",
  merge:
    "Merge: merging the branch into a temporary candidate alongside current main. Fast — a real hang here is unusual.",
  "resolve-conflict":
    "Resolve conflict: another task was merged into main first and the merge conflicted. A provably-safe conflict on an already-reviewed task (both sides purely adding distinct lines, a lockfile, or generated output) is resolved here in the isolated candidate — the original review is preserved, only the resolution delta is reviewed, and one combined gate runs on the resolved tree. Anything else restarts the full engineering/review cycle instead.",
  build:
    "Build: building the merged candidate with the project's own build script, to catch build breaks the branch's diff alone couldn't see.",
  done: "Done: fast-forwarding main to the validated candidate and cleaning up the temporary worktree/branch.",
};

/** What a check step actually runs: its command, or the built-in guard name. */
function stepAction(s: CheckPlanStep): string {
  if (s.command) return s.command;
  if (s.kind) return `${s.kind} (built-in guard)`;
  return "—";
}

function fmtTimeout(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "no timeout";
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const min = ms / 60_000;
  return `${Number.isInteger(min) ? min : min.toFixed(1)}m`;
}

/** One tooltip line per check step: label, command/kind, timeout, dependencies. */
function stepLine(s: CheckPlanStep): string {
  const bits = [`timeout ${fmtTimeout(s.timeoutMs)}`];
  if (s.cwd) bits.push(`in ${s.cwd}`);
  if (s.dependsOn.length) bits.push(`after ${s.dependsOn.join(", ")}`);
  if (!s.required) bits.push("optional");
  return `  • ${s.name}: ${stepAction(s)} · ${bits.join(" · ")}`;
}

/**
 * Text for the `check` stage pane (#0458/#0460) — the real merge-gate steps
 * resolved from this repo's `repoos.toml`, not a hardcoded RepoOS flow. The
 * snapshot is re-resolved on every pipeline event, so a config change mid-run
 * is reflected on the next stage update. Falls back to a generic line with no
 * plan. Rendered in the teleported hover pane and reused for the aria-label.
 */
const checkTooltip = computed<string>(() => {
  const plan = snapshot.value?.checkPlan;
  if (!plan || plan.steps.length === 0) {
    // #0592: an error-free empty plan SKIPS the gate — nothing was verified,
    // and this is deliberately not described as green. A broken plan (errors)
    // fails red; the tooltip says so instead of the setup reminder.
    if (plan && plan.errors?.length) {
      return `Check: the declared check plan is broken and the gate FAILS red before any step runs — ${plan.errors.join("; ")}`;
    }
    return (
      "Check: nothing to verify — no check plan is configured in repoos.toml (the gate is " +
      "skipped, never a pass). That's fine while there's no code to build or test. When there " +
      "is: run `repoos check --print-plan` for a starting [[check.steps]] TOML, or file the " +
      "setup task below. user-docs/check.md explains the gate."
    );
  }
  const intro =
    `Check: running the repo's merge gate against the merged candidate — ${plan.steps.length} ` +
    `step(s) from repoos.toml, profile "${plan.defaultProfile}".`;
  return [intro, ...plan.steps.map(stepLine)].join("\n");
});

/** The hover tooltip for a stage: plan-driven for `check`, fixed otherwise. */
function stageTitle(s: string): string {
  return s === "check" ? checkTooltip.value : (STAGE_INFO[s] ?? "");
}

/**
 * Click a pipeline stage → open that task's drawer on the Debug tab (#0458).
 * The `check` stage also asks the Debug panel to reveal the merge-gate check's
 * execution: while running it scrolls to the live output, after it finishes to
 * the recorded run, and before it starts the panel simply opens — the focus is
 * applied as soon as a matching run appears.
 */
async function onStageClick(stage: string): Promise<void> {
  const job = active.value;
  if (!job) return;
  let task: Task | null = repo.tasks.find((t) => t.id === job.taskId) ?? null;
  if (!task) {
    try {
      task = await api<Task>(`/api/tasks/${encodeURIComponent(job.taskId)}`);
    } catch {
      return;
    }
  }
  ui.open(task);
  ui.activeTab = "debug";
  ui.debugView = "logs";
  if (stage === "check") ui.focusDebugCheck(job.taskId, "merge-gate");
}

/** Accessible name for the collapsed strip (active task + queued ids); not a native title. */
const stripTooltip = computed(() => {
  let t = "Integration pipeline — ";
  if (idle.value) return t + "idle";
  const parallelSuffix = showParallel.value
    ? " · Also running: " + parallel.value.map((p) => "#" + p.taskId).join(" ")
    : "";
  const queueSuffix =
    (showQueue.value ? " · Queue: " + queue.value.map((id) => "#" + id).join(" ") : "") +
    parallelSuffix;
  if (active.value) {
    return t + "#" + active.value.taskId + " " + (active.value.stage ?? "…") + queueSuffix;
  }
  return t + "integrating" + queueSuffix;
});

function stageClass(s: string, i: number): string {
  // On failure the failing stage is pinned red; earlier stages stay checked
  // (green) and later stages remain pending (todo).
  if (active.value?.failed) {
    if (i < failedIndex.value) return "done";
    if (i === failedIndex.value && failedIndex.value >= 0) return "failed";
    return "todo";
  }
  if (i < currentIndex.value) return "done";
  if (i === currentIndex.value) return "current";
  return "todo";
}

// ── #0592: the repo has no check plan — the gate skips, never green ────────
// Shown as a compact amber strip in the expanded bar with the one-click
// "file the setup task" action, so the reminder is actionable right here.

/** True when the repo's resolved check plan is genuinely empty and error-free
 *  (#0592). An empty plan WITH errors fails the gate red — that is not "no
 *  checks configured" and must not show the amber setup strip. */
const planEmpty = computed(() => {
  const plan = snapshot.value?.checkPlan;
  return Boolean(plan) && isGenuinelyEmptyPlan(plan!);
});

/**
 * #1145: a phone has no room for an ambient strip that only says "idle". The
 * bar hides there when there is nothing to act on — but an empty check plan is
 * attention-required, so it stays visible in that state.
 */
const idleAndQuiet = computed(() => idle.value && !planEmpty.value);

const filingSetupTask = ref(false);

async function fileSetupTask(): Promise<void> {
  if (filingSetupTask.value) return;
  filingSetupTask.value = true;
  try {
    await fileCheckSetupTask();
    repo.pushToast("Task filed — set up check.steps in repoos.toml", "info");
  } catch (err) {
    repo.pushToast(err instanceof Error ? err.message : String(err), "error");
  } finally {
    filingSetupTask.value = false;
  }
}
</script>

<template>
  <div class="ibar-wrap" :class="{ collapsed, 'is-idle': idleAndQuiet }">
    <!-- Collapsed thin strip: one row with a summary pill + expand toggle -->
    <div
      v-if="collapsed"
      class="ibar-strip"
      role="button"
      tabindex="0"
      data-test-id="integration-strip"
      :aria-label="stripTooltip"
      @click="collapsed = false"
      @keydown.enter.prevent="collapsed = false"
      @keydown.space.prevent="collapsed = false"
    >
      <span
        class="strip-dot"
        :class="{
          idle: idleAndQuiet,
          warn: idle && planEmpty,
          run: !idle && !active?.failed,
          err: active?.failed,
        }"
      ></span>
      <span class="strip-label">
        <template v-if="idle">
          <template v-if="planEmpty">No checks configured — open for details</template>
          <template v-else>Integration pipeline idle</template>
        </template>
        <template v-else-if="active">
          <span class="mono">#{{ active.taskId }}</span>
          <template v-if="active.failed"> integration failed</template>
          <template v-else>
            <template v-if="pipelineStalled">{{ activeBarTitle }}</template>
            <template v-else>
              integrating…
              <span class="mono dim">{{ integrationStageLabel(active.stage) }}</span>
              <button
                v-if="timerText"
                type="button"
                class="ibar-chip ibar-chip--timer mono"
                :class="{ 'ibar-chip--countdown': timerCountdown && timerHistory }"
                :aria-label="timerTipAria"
                aria-describedby="integration-timer-tip"
                :aria-pressed="timerHistory ? timerCountdown : undefined"
                data-test-id="integration-timer"
                @mouseenter="showTimerTip"
                @focus="showTimerTip"
                @mouseleave="hideTimerTip"
                @blur="hideTimerTip"
                @click.stop="toggleTimerMode"
                @keydown.enter.stop
                @keydown.space.stop
              >
                {{ timerText }}
              </button>
            </template>
          </template>
        </template>
        <template v-else>Integrating…</template>
      </span>
      <span v-if="showQueue" class="strip-queue">
        <span class="strip-queue-ellipsis">
          <span class="strip-queue-label">Queue:</span>
          <span v-for="q in queue" :key="q" class="ibar-chip mono" :title="'#' + q + ' queued'"
            >#{{ q }}</span
          >
        </span>
      </span>
      <ChevronUp class="strip-chev" aria-hidden="true" />
    </div>

    <!-- Expanded bar -->
    <div v-else ref="barEl" class="ibar">
      <div class="ibar-top">
        <template v-if="idle">
          <span class="ibar-title">
            <span class="bar-dot idle"></span>
            Integration pipeline idle
          </span>
          <span class="ibar-idle-hint"
            >Queued close-outs appear here as they are synced, merged, built and checked.</span
          >
        </template>

        <template v-else-if="active">
          <span class="ibar-title">
            <span class="bar-dot" :class="{ run: !active.failed, err: active.failed }"></span>
            <span class="mono">#{{ active.taskId }}</span>
            <template v-if="active.failed"> integration failed</template>
            <template v-else-if="pipelineStalled">
              <span class="ibar-stalled">{{ activeBarTitle }}</span>
            </template>
            <template v-else> integrating</template>
            <button
              v-if="timerText && !pipelineStalled"
              type="button"
              class="ibar-chip ibar-chip--timer mono"
              :class="{ 'ibar-chip--countdown': timerCountdown && timerHistory }"
              :aria-label="timerTipAria"
              aria-describedby="integration-timer-tip"
              :aria-pressed="timerHistory ? timerCountdown : undefined"
              data-test-id="integration-timer"
              @mouseenter="showTimerTip"
              @focus="showTimerTip"
              @mouseleave="hideTimerTip"
              @blur="hideTimerTip"
              @click="toggleTimerMode"
            >
              {{ timerText }}
            </button>
          </span>

          <div v-if="pipelineStalled && !active.failed" class="ibar-stall-actions">
            <button
              type="button"
              class="bar-btn bar-btn-neutral"
              :disabled="pipelineRecoverBusy"
              @click="cancelStalledPipeline"
            >
              Cancel
            </button>
            <button
              type="button"
              class="bar-btn bar-btn-neutral primary"
              :disabled="pipelineRecoverBusy"
              @click="retryStalledPipeline"
            >
              {{ pipelineRecoverBusy ? "Working…" : "Retry" }}
            </button>
          </div>

          <ol class="stages" :aria-label="'Integration stages'" @mouseleave="hideStagePane">
            <li v-for="(s, i) in INTEGRATION_STAGES" :key="s" class="stage-item">
              <button
                type="button"
                class="stage"
                :class="stageClass(s, i)"
                :aria-label="`${s}: ${stageTitle(s)}`"
                @mouseenter="showStagePane(s)"
                @focus="showStagePane(s)"
                @blur="hideStagePane"
                @click="onStageClick(s)"
              >
                <span class="stage-mark" aria-hidden="true">
                  <svg v-if="i < currentIndex" viewBox="0 0 24 24" class="stage-check" fill="none">
                    <path
                      d="M5 13l4 4L19 7"
                      stroke="currentColor"
                      stroke-width="2.5"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                  <span
                    v-else
                    class="stage-dot"
                    :class="{ spinning: i === currentIndex && !active.failed }"
                  ></span>
                </span>
                <span class="stage-name">{{ s }}</span>
              </button>
              <span v-if="i < INTEGRATION_STAGES.length - 1" class="stage-arrow" aria-hidden="true"
                >→</span
              >
            </li>
          </ol>

          <div v-if="active.failed" class="ibar-err">
            <div class="ibar-err-text">
              <span class="err-label">Failed at {{ active.stage ?? "…" }}</span>
              <span class="err-msg">{{
                active.error ?? "The integration could not be completed."
              }}</span>
            </div>
            <button type="button" class="bar-btn" @click="retry">Retry</button>
          </div>
        </template>

        <button
          type="button"
          class="ibar-toggle"
          :title="'Collapse integration pipeline'"
          aria-label="Collapse integration pipeline"
          @click="collapsed = true"
        >
          <ChevronDown class="bar-chev" aria-hidden="true" />
        </button>
      </div>

      <div v-if="showParallel" class="ibar-queue ibar-parallel">
        <span class="queue-label">Also running:</span>
        <span
          v-for="p in parallel"
          :key="p.taskId"
          class="ibar-chip mono"
          :aria-label="'#' + p.taskId + ' ' + p.phase"
          >#{{ p.taskId }} ·
          {{
            p.phase === "publishing" ? "waiting for publish turn" : integrationStageLabel(p.stage)
          }}</span
        >
      </div>

      <div v-if="showQueue" class="ibar-queue">
        <span class="queue-label">Queue:</span>
        <span v-for="q in queue" :key="q" class="ibar-chip mono" :title="'#' + q + ' queued'"
          >#{{ q }}</span
        >
      </div>

      <!-- #0592: no check plan — the gate is skipped, never green. Amber
           strip with the two easy paths: file the setup task, or follow the
           CLI hint by hand. -->
      <div v-if="planEmpty" class="ibar-plan-empty">
        <span class="ibar-plan-empty-text">
          <strong>No checks configured</strong> — nothing is verified in this pipeline. Run
          <code>repoos check --print-plan</code> once the repo can build or test, or
        </span>
        <button
          type="button"
          class="ibar-plan-empty-btn"
          :disabled="filingSetupTask"
          @click="fileSetupTask"
        >
          {{ filingSetupTask ? "Filing…" : "file the setup task" }}
        </button>
      </div>
    </div>

    <!-- Stage hover pane (#0460). Teleported to <body>: the bar lives in a
         stacking context (fixed + transform on the desktop variant) where a
         plain fixed child would be trapped. Anchored above the bar, centred
         on it, and pointer-transparent so it never blocks a stage click.
         Content comes from the same `stageTitle()` source the aria-labels use. -->
    <Teleport to="body">
      <div
        v-if="hoveredStage"
        class="stage-pane"
        :class="{ 'is-check': hoveredStage === 'check' }"
        role="tooltip"
        :style="paneStyle"
      >
        <p class="stage-pane-text">{{ stageTitle(hoveredStage) }}</p>
      </div>
    </Teleport>

    <!-- Timer tooltip (#0819). The global plain-text tooltip cannot style a
         chip or a fainter italic instruction, so this two-line pane is
         teleported to <body> (the bar's stacking context would trap it),
         anchored above the chip, and pointer-transparent. It deliberately does
         NOT set `data-overlay-layer`: per #0575 that attribute is for
         interactive floating layers, never a click-through tooltip, and
         `pointer-events: none` is what keeps it inert while a modal is open. -->
    <Teleport to="body">
      <div
        v-if="timerTipOpen"
        id="integration-timer-tip"
        class="timer-tip"
        role="tooltip"
        data-test-id="integration-timer-tip"
        :style="timerTipStyle"
      >
        <span class="timer-tip-chip mono">{{ timerTipChip }}</span>
        <span class="timer-tip-line">{{ timerTipLine }}</span>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.ibar-wrap {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  /* The integration status is useful ambient UI, never a modal. Keep it
     below the drawer and its backdrop so it cannot cover or intercept them. */
  z-index: 60;
  pointer-events: none;
}

.ibar-wrap > * {
  pointer-events: auto;
}

.ibar {
  background: var(--panel-solid);
  border-top: 1px solid var(--border);
  box-shadow: 0 -8px 24px rgba(0, 0, 0, 0.35);
  padding: 8px 14px 10px;
}

.ibar-top {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.ibar-toggle {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  margin-left: auto;
  align-self: flex-start;
  border: none;
  background: none;
  color: var(--txt-faint);
  cursor: pointer;
}

.ibar-toggle:hover {
  color: var(--txt);
}

.bar-chev {
  width: 16px;
  height: 16px;
}

.ibar-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--txt);
  white-space: nowrap;
}

.bar-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.bar-dot.idle {
  background: var(--txt-faint);
}

.bar-dot.run {
  background: var(--cyan);
  box-shadow: 0 0 8px var(--cyan);
}

.bar-dot.err {
  background: var(--red);
  box-shadow: 0 0 8px var(--red);
}

.ibar-idle-hint {
  font-size: 12px;
  color: var(--txt-faint);
}

.ibar-chip {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--txt-dim);
  background: var(--chip-bg);
  border-radius: 999px;
  padding: 1px 8px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* Clickable timer chip (#0814): counts up by default, switches to a countdown
   from the recent-run median on click. It is a button so keyboard users reach
   the same tooltip and toggle. */
.ibar-chip--timer {
  font-family: inherit;
  line-height: inherit;
  border: none;
  cursor: pointer;
}
.ibar-chip--timer:hover {
  color: var(--txt);
  background: var(--nav-hover-bg);
}
.ibar-chip--timer:focus-visible {
  outline: 2px solid var(--border-bright);
  outline-offset: 2px;
}
/* Countdown mode is deliberately distinct from the elapsed stopwatch. */
.ibar-chip--countdown {
  font-style: italic;
  color: var(--cyan);
  background: var(--cyan-dim);
}

.stages {
  display: flex;
  align-items: center;
  gap: 2px;
  list-style: none;
  margin: 0;
  padding: 4px 0;
  flex-wrap: wrap;
}

.stage-item {
  display: flex;
  align-items: center;
}

.stage {
  display: flex;
  align-items: center;
  gap: 6px;
  font: inherit;
  font-size: 12px;
  color: var(--txt-faint);
  white-space: nowrap;
  cursor: pointer;
  border: none;
  background: none;
  padding: 0;
}

.stage:hover .stage-name {
  color: var(--txt);
}

.stage-mark {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
}

.stage-check {
  width: 14px;
  height: 14px;
  color: var(--green);
}

.stage.dot {
  background: var(--txt-faint);
  border-radius: 50%;
  width: 8px;
  height: 8px;
  border: 2px solid var(--txt-faint);
  box-sizing: content-box;
}

.stage-dot {
  width: 8px;
  height: 8px;
  border: 2px solid var(--txt-faint);
  border-radius: 50%;
  box-sizing: content-box;
}

.stage-dot.spinning {
  border-top-color: var(--cyan);
  border-right-color: var(--cyan);
  animation: ibar-spin 0.9s linear infinite;
}

.stage.done .stage-name {
  color: var(--txt-dim);
}

.stage.current .stage-name {
  color: var(--cyan);
  font-weight: 600;
}

.stage.failed .stage-name {
  color: var(--red);
  font-weight: 600;
}

.stage.failed .stage-dot,
.stage.failed .stage-mark {
  color: var(--red);
}

.stage.failed .stage-dot {
  border-color: var(--red);
  border-top-color: var(--red);
  border-right-color: var(--red);
}

.stage-arrow {
  color: var(--txt-faint);
  margin-left: 2px;
  margin-right: 2px;
}

.ibar-err {
  display: flex;
  align-items: center;
  gap: 12px;
  background: var(--red-tint);
  border: 1px solid var(--red-border-tint);
  border-radius: 9px;
  padding: 8px 12px;
  margin-top: 6px;
}

.ibar-err-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.err-label {
  font-size: 11px;
  font-weight: 700;
  color: var(--red);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.err-msg {
  font-size: 12px;
  color: var(--txt);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.bar-btn {
  flex-shrink: 0;
  border: 1px solid var(--red-border-tint);
  background: var(--red-tint);
  color: var(--red);
  font-size: 12px;
  font-weight: 600;
  padding: 5px 14px;
  border-radius: 8px;
  cursor: pointer;
  transition: 0.15s;
}

.bar-btn:hover {
  background: var(--red);
  /* hardcode-ok: theme-independent accent/status text color, verified by the rendered audit (#0596 triage) */
  color: #fff;
}

.ibar-stalled {
  color: var(--amber);
  font-weight: 600;
  text-transform: lowercase;
}

.ibar-stall-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.bar-btn-neutral {
  border-color: var(--border);
  background: var(--chip-bg);
  color: var(--txt-dim);
}

.bar-btn-neutral:hover:not(:disabled) {
  background: var(--panel-solid);
  color: var(--txt);
}

.bar-btn-neutral.primary {
  border-color: var(--cyan-border-tint, var(--border));
  color: var(--cyan);
}

.ibar-queue {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--border);
  font-size: 12px;
}

.queue-label {
  color: var(--txt-faint);
  font-size: 12px;
}

/* #0592: plain "no checks configured" strip — amber, informational, never green. */
.ibar-plan-empty {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed var(--border);
  border-bottom: none;
  font-size: 12px;
  background: transparent;
}

.ibar-plan-empty-text {
  color: var(--amber);
  min-width: 0;
}

.ibar-plan-empty-text strong {
  font-weight: 700;
}

.ibar-plan-empty-text code {
  font-family: "JetBrains Mono", monospace;
  font-size: 11px;
}

.ibar-plan-empty-btn {
  border: 1px solid var(--amber-border-tint);
  color: var(--amber);
  background: none;
  font-size: 11.5px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 7px;
  cursor: pointer;
  flex-shrink: 0;
  transition: 0.15s;
}

.ibar-plan-empty-btn:hover:not(:disabled) {
  background: var(--amber-tint);
}

.ibar-plan-empty-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

/* Queue segment yields space first (higher flex-shrink); label can still ellipsize. */
.strip-queue {
  flex: 0 4 auto;
  min-width: 0;
  max-width: 45%;
  overflow: hidden;
}

.strip-queue-ellipsis {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.strip-queue-label {
  color: var(--txt-faint);
  font-size: 12px;
  margin-right: 4px;
}

.strip-queue-ellipsis .ibar-chip {
  display: inline-block;
  vertical-align: baseline;
  margin-left: 6px;
}

/* Collapsed thin strip */
.ibar-strip {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  background: var(--panel-solid);
  border-top: 1px solid var(--border);
  box-shadow: 0 -8px 24px rgba(0, 0, 0, 0.35);
  padding: 6px 14px;
  cursor: pointer;
  font-size: 12px;
  color: var(--txt-dim);
  text-align: left;
}

.strip-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.strip-dot.idle {
  background: var(--txt-faint);
}

.strip-dot.run {
  background: var(--cyan);
  box-shadow: 0 0 8px var(--cyan);
}

.strip-dot.err {
  background: var(--red);
  box-shadow: 0 0 8px var(--red);
}

/* Attention-required while otherwise idle: no check plan (#1145). */
.strip-dot.warn {
  background: var(--amber);
}

.strip-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.strip-label .ibar-chip {
  margin-left: 6px;
}

.dim {
  color: var(--txt-faint);
}

.strip-chev {
  width: 16px;
  height: 16px;
  color: var(--txt-faint);
  flex-shrink: 0;
}

/* Mobile: stay full-width but always float clear of the bottom tab bar,
   whose height is safe-area aware (see .tabbar in style.css). Use the same
   offset FloatingHeads uses so nothing tucks under the nav, and keep this
   bar below FloatingHeads (z-index 70) but above the tab bar (z-index 50)
   so the CTO/Ross buttons stay visible and tappable on top of it. The bar
   no longer touches the viewport edge, so give it a card look rather than
   the dock's top-border/upward-shadow treatment. */
@media (max-width: 719.98px) {
  /* #1145: an idle pipeline is ambient desktop chrome, not phone content. A
     quiet bar floats over the queue and hides the last card. Active, failed,
     stalled and attention-required (no check plan) states stay visible. */
  .ibar-wrap.is-idle {
    display: none;
  }

  .ibar-wrap {
    /* Keep the active pipeline card clear of Work's fixed phone add button. */
    right: 82px;
    max-width: calc(100vw - 100px);
    bottom: calc(74px + var(--safe-bot));
    z-index: 60;
  }

  .ibar,
  .ibar-strip {
    border: 1px solid var(--border);
    border-radius: 14px;
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.25);
  }
}

/* Desktop: float the bar as a content-sized, rounded panel near the bottom
   of the viewport instead of a full-bleed dock. */
@media (min-width: 720px) {
  .ibar-wrap {
    left: 50%;
    right: auto;
    bottom: 14px;
    transform: translateX(-50%);
  }

  .ibar,
  .ibar-strip {
    width: fit-content;
    max-width: min(680px, calc(100vw - 28px));
    border: 1px solid var(--border);
    border-radius: 16px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.25);
  }

  .ibar-strip {
    border-radius: 999px;
    padding: 7px 16px;
  }

  .ibar {
    padding: 10px 16px 12px;
  }
}

@keyframes ibar-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .stage-dot.spinning {
    animation: none;
  }
}
</style>
