<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { COLUMNS, sortTasks, useRepoStore } from "../stores/repo";
import type { Column } from "../stores/repo";
import type { Task } from "../types";
import { useConfigStore } from "../stores/config";
import TaskCard from "./TaskCard.vue";
import RestartTaskDialog from "./RestartTaskDialog.vue";
import ReviewConfirmDialog from "./ReviewConfirmDialog.vue";
import { confirmDependencyOverride } from "../lib/task-dependencies";
import {
  applyCollapseDefaults,
  isColumnCollapsed,
  toggleColumnCollapsed,
} from "../lib/boardCollapse";
import {
  isValidBoardMove,
  isValidHumanBoardMove,
  boardMoveRejectionReason,
} from "../lib/taskTransitions";

const DEFAULT_EMPTY: Record<string, string> = {
  draft: "No drafts yet",
  ready: "Nothing ready to start",
  inbox: "Nothing waiting in the inbox",
  active: "Nothing in progress",
  review: "No tasks waiting for review",
  done: "Nothing finished yet",
};

const props = withDefaults(
  defineProps<{
    col: Column;
    barColor?: string;
    forceExpand?: boolean;
    dragEnabled?: boolean;
    highlightId?: string | null;
    /** Optional per-status task list (e.g. the Work Queue's show/hide
     *  filters). When omitted the column reads the store's byStatus list. */
    tasks?: Task[] | null;
  }>(),
  {
    barColor: "",
    forceExpand: false,
    dragEnabled: true,
    highlightId: null,
    tasks: null,
  },
);

const repo = useRepoStore();
const config = useConfigStore();
const collapsed = computed(() => !props.forceExpand && isColumnCollapsed(props.col.id));

const displayEmpty = computed(() => {
  const board = config.data?.board as { emptyColumnText?: string } | undefined;
  const override = board?.emptyColumnText;
  return (
    (typeof override === "string" && override.trim() ? override : "") ||
    DEFAULT_EMPTY[props.col.id] ||
    ""
  );
});

watch(
  () => [repo.loading, repo.boardLoaded] as const,
  ([loading, boardLoaded]) => {
    if (!loading && boardLoaded) {
      const board = config.data?.board as { doneCollapsedByDefault?: boolean } | undefined;
      applyCollapseDefaults({
        byStatus: repo.byStatus,
        columns: COLUMNS,
        doneCollapsedByDefault: board?.doneCollapsedByDefault,
      });
    }
  },
  { immediate: true },
);

const bodyEl = ref<HTMLElement | null>(null);
const scrollable = ref(false);

// The column keeps a bounded slice mounted. Heights are learned from rendered
// cards so long titles and different card contents retain a useful scroll range.
const WINDOW_SIZE = 40;
const ESTIMATED_HEIGHT = 150;
/** Matches `.col-body { --board-col-card-gap }` — read live for clear's 12px. */
const colGap = ref(10);
const scrollTop = ref(0);
const heightVersion = ref(0);
const actualHeights = new Map<string, number>();
let cardObserver: ResizeObserver | null = null;
const columnTasks = computed(() => {
  const tasks = props.tasks ?? repo.byStatus(props.col.id);
  return props.col.id === "done" && repo.sortOrder === "current"
    ? sortTasks(tasks, "recent", "done")
    : tasks;
});
function refreshColGap(): void {
  const el = bodyEl.value;
  if (!el) return;
  const raw = getComputedStyle(el).getPropertyValue("--board-col-card-gap").trim();
  const parsed = parseFloat(raw);
  const next = Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
  if (next !== colGap.value) {
    colGap.value = next;
    heightVersion.value++;
  }
}
const virtualRowStride = (id: string) => {
  const measured = actualHeights.get(id);
  if (measured !== undefined) return measured;
  return ESTIMATED_HEIGHT + colGap.value;
};
const offsets = computed(() => {
  void heightVersion.value;
  const result = [0];
  for (const task of columnTasks.value)
    result.push(result[result.length - 1] + virtualRowStride(task.id));
  return result;
});
const windowStart = computed(() => {
  if (props.col.id !== "done") return 0;
  const positions = offsets.value;
  let lo = 0,
    hi = columnTasks.value.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (positions[mid + 1] < scrollTop.value) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(Math.max(0, lo - 10), Math.max(0, columnTasks.value.length - WINDOW_SIZE));
});
const windowEnd = computed(() =>
  Math.min(columnTasks.value.length, windowStart.value + WINDOW_SIZE),
);
const renderedTasks = computed(() =>
  collapsed.value
    ? []
    : props.col.id === "done"
      ? columnTasks.value.slice(windowStart.value, windowEnd.value)
      : columnTasks.value,
);
const topSpace = computed(() => offsets.value[windowStart.value]);
const bottomSpace = computed(
  () => offsets.value[columnTasks.value.length] - offsets.value[windowEnd.value],
);
const topSpacerStyle = computed(() => {
  const space = topSpace.value;
  if (!space) return undefined;
  return {
    height: `${Math.max(0, space)}px`,
    flexShrink: 0,
  };
});
const bottomSpacerStyle = computed(() => {
  const space = bottomSpace.value;
  if (!space) return undefined;
  return {
    height: `${Math.max(0, space)}px`,
    flexShrink: 0,
  };
});
/**
 * Rows keep their real height (#1335): an earlier fixed-stride scheme forced
 * every row to 150px with a negative bottom margin, so any taller card was
 * drawn over the next one. Instead, when a measured height differs from what
 * the offsets assumed and the row sits above the viewport, scrollTop absorbs
 * the difference so visible cards do not jump (#1309).
 */
function recordHeight(el: HTMLElement): boolean {
  const id = el.dataset.virtualTask;
  const height = el.getBoundingClientRect().height;
  if (!id || height <= 0) return false;
  const previous = actualHeights.get(id) ?? ESTIMATED_HEIGHT + colGap.value;
  if (actualHeights.get(id) === height) return false;
  actualHeights.set(id, height);
  const body = bodyEl.value;
  if (
    body &&
    height !== previous &&
    el.getBoundingClientRect().top < body.getBoundingClientRect().top
  ) {
    body.scrollTop += height - previous;
  }
  return true;
}
function observeCards() {
  if (!cardObserver || !bodyEl.value) return;
  cardObserver.disconnect();
  let changed = false;
  bodyEl.value.querySelectorAll<HTMLElement>("[data-virtual-task]").forEach((el) => {
    el.style.marginBottom = "";
    if (recordHeight(el)) changed = true;
    cardObserver!.observe(el);
  });
  if (changed) heightVersion.value++;
}
function virtualTaskStyle(_id: string) {
  return { flexShrink: 0 };
}
function onScroll() {
  scrollTop.value = bodyEl.value?.scrollTop ?? 0;
}
watch(renderedTasks, () => nextTick(observeCards));

let mo: MutationObserver | null = null;
let ro: ResizeObserver | null = null;

const checkScroll = () => {
  const el = bodyEl.value;
  scrollable.value = !!(el && el.scrollHeight > el.clientHeight + 1);
};

onMounted(() => {
  if (props.col.id === "done" && repo.doneAckCount > 0 && collapsed.value)
    toggleColumnCollapsed("done");
  const el = bodyEl.value;
  if (!el) return;
  if (props.col.id === "done") refreshColGap();
  checkScroll();
  if ("ResizeObserver" in window) {
    cardObserver = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        if (recordHeight(entry.target as HTMLElement)) changed = true;
      }
      if (changed) {
        heightVersion.value++;
      }
    });
    observeCards();
  }
  mo = new MutationObserver(() => checkScroll());
  mo.observe(el, { childList: true, subtree: true });
  if ("ResizeObserver" in window) {
    ro = new ResizeObserver(() => checkScroll());
    ro.observe(el);
  }
  window.addEventListener("resize", checkScroll);
});
onUnmounted(() => {
  cardObserver?.disconnect();
  mo?.disconnect();
  ro?.disconnect();
  window.removeEventListener("resize", checkScroll);
});
watch(collapsed, () => nextTick(checkScroll));

const collapsedColor = computed(() => props.barColor || props.col.color);

const taskCount = computed(() => columnTasks.value.length);

/**
 * 0..1 — how far the collapsed column's colour band reaches before it fades
 * into the panel. A log curve, not linear: the Done column routinely holds
 * hundreds of tasks while the others hold a handful, so linear would peg
 * every column at full. ~1 task ≈ 28%, ~5 ≈ 45%, ~20 ≈ 70%, 100+ ≈ full.
 */
const fillFraction = computed(() => {
  const n = taskCount.value;
  if (n <= 0) return 0;
  return Math.min(1, 0.15 + Math.log10(n + 1) * 0.42);
});

/** CSS vars for the collapsed capsule: its colour and how full it looks. */
const capStyle = computed(() =>
  collapsed.value
    ? { "--cap-color": collapsedColor.value, "--cap-fill": String(fillFraction.value) }
    : undefined,
);

/** Task that just left this column (for ghost animation). */
const leavingTaskName = computed(() => {
  const ts = repo.transitionState;
  if (!ts || ts.from !== props.col.id) return null;
  const t = repo.tasks.find((item) => item.id === ts.id);
  return t?.title ?? null;
});

const dragOver = ref(false);
let dragDepth = 0;

/**
 * Why dragging `task` onto the column for `toColId` can't land there, or null
 * when the move is allowed. Shared by the hover cue (dropCheck) and the drop
 * itself (onDrop), so the cue never promises a drop that would then fail and
 * no drag source can bypass the check. The done column's checks need live
 * agent/review state taskTransitions.ts has no way to know, so they're
 * inlined here rather than folded into boardMoveRejectionReason.
 */
function moveRejection(task: Task, toColId: string): string | null {
  if (task.status === toColId) return null;
  if (toColId === "done") {
    if (task.status !== "review") return "Only review tasks can be moved to done.";
    if (repo.reviewFor(task.id)?.running) return "Waiting for automatic review to finish.";
    return null;
  }
  // Mirrors the drawer's Review button, which disables itself while the
  // agent is running: the commit-and-validate gate would otherwise run
  // against a worktree the agent might still be writing to.
  if (task.status === "active" && toColId === "review" && repo.isRunning(task.id)) {
    return "The agent is still coding — Review becomes available when the turn ends.";
  }
  if (!isValidBoardMove(task.status, toColId)) {
    return boardMoveRejectionReason(task.status, toColId);
  }
  return null;
}

/** Hover cue for the column: null (no drag in progress, or a no-op drag back
 *  onto its own column) means "not applicable", not "invalid". A human task's
 *  move validity is checked without a reason string — the plain-English cue is
 *  for agent-owned tasks. */
const dropCheck = computed<{ valid: boolean; reason: string | null } | null>(() => {
  const t = repo.draggingTask;
  if (!t || t.status === props.col.id) return null;
  if (t.assignee === "human")
    return { valid: isValidHumanBoardMove(t.status, props.col.id), reason: null };
  const reason = moveRejection(t, props.col.id);
  return reason ? { valid: false, reason } : { valid: true, reason: null };
});
const dropIsValid = computed(() => (dropCheck.value === null ? null : dropCheck.value.valid));

function onDragEnter(e: DragEvent): void {
  if (!props.dragEnabled) return;
  dragDepth++;
  dragOver.value = true;
  e.preventDefault();
  // Fire once per genuine column-enter (not nested child re-entries, which
  // also dispatch dragenter) — the toast the user gets on a rejected drop
  // moved here so it shows the moment the drag hovers an invalid column,
  // not only after they release the mouse and the drop silently refuses.
  if (dragDepth === 1 && dropCheck.value?.valid === false && dropCheck.value.reason) {
    repo.pushToast(dropCheck.value.reason, "error");
  }
}

function onDragOver(e: DragEvent): void {
  if (!props.dragEnabled) return;
  // Only allow the drop when it would actually succeed — a dragover that
  // never calls preventDefault means the browser refuses the drop and shows
  // its native "not allowed" cursor on its own, so an invalid target is
  // rejected before the user ever releases the mouse, not after.
  if (dropIsValid.value === false) {
    if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
    return;
  }
  e.preventDefault();
}

function onDragLeave(): void {
  if (!props.dragEnabled) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragOver.value = false;
}

/** Task whose dirty-worktree restart choice is awaiting an answer — same
 *  dialog TaskCard/TaskDrawer use for the Start work button, so dragging
 *  ready onto active behaves identically instead of silently picking
 *  resume-or-clean on the human's behalf. */
const restartTask = ref<Task | null>(null);
const restartOverrideDependencies = ref(false);

/**
 * #0507: a task dragged into the review column, awaiting the same
 * run-checks / skip-checks answer the drawer's Review button asks for. Moving
 * to `review` is a request that starts the handoff finalization (scoped
 * `repoos check` → commit gate → `review`), not a status write — so a drag must
 * not be the one route that skips asking.
 */
const reviewTask = ref<Task | null>(null);
function closeReviewConfirm(): void {
  reviewTask.value = null;
}
async function confirmReviewWith(runChecks: boolean): Promise<void> {
  const task = reviewTask.value;
  closeReviewConfirm();
  if (!task) return;
  try {
    await repo.requestReview(task, { skipChecks: !runChecks, origin: "board-drag" });
  } catch (err) {
    repo.onError(err);
  }
}

async function onDrop(e: DragEvent): Promise<void> {
  if (!props.dragEnabled) return;
  e.preventDefault();
  clearDragOver();
  const id = e.dataTransfer?.getData("text/plain");
  if (!id) return;
  const task = repo.tasks.find((t) => t.id === id);
  if (!task || task.status === props.col.id) return;
  try {
    if (task.assignee === "human") {
      await repo.setStatus(task, props.col.id);
      if (isColumnCollapsed(props.col.id)) toggle();
      return;
    }
    // Re-check the move with the same function the hover cue used. A drag
    // source that bypasses dragover (a programmatic drop, another browser's
    // quirks) still cannot land an invalid move silently: it throws the same
    // plain-English reason and toasts it below.
    const rejection = moveRejection(task, props.col.id);
    if (rejection) throw new Error(rejection);
    if (props.col.id === "done") {
      // Done is never an ordinary board status transition: its endpoint owns
      // the review-running 409, merge, check, and worktree cleanup. This also
      // prevents a drag from bypassing the disabled drawer/card action.
      await moveDraggedToDone(task);
    } else if (props.col.id === "active" && task.status === "ready") {
      // Same as clicking Start work — provisions the worktree/branch and
      // spawns the agent, not a bare status write, so it needs the real
      // action rather than repo.setStatus.
      const overrideDependencies = await confirmDependencyOverride(task.blockedBy);
      if (task.blockedBy?.length && !overrideDependencies) return;
      if (task.git?.dirty) {
        restartTask.value = task;
        restartOverrideDependencies.value = overrideDependencies;
      } else {
        await repo.startWork(task, "resume", undefined, overrideDependencies);
      }
    } else if (props.col.id === "review") {
      // Ask before starting a check, exactly like the drawer's Review button.
      reviewTask.value = task;
    } else {
      await repo.setStatus(task, props.col.id);
    }
    if (isColumnCollapsed(props.col.id)) toggle();
  } catch (err) {
    onDraggedMoveError(err);
  }
}

/** True while a board-initiated close-out request is in flight — the same
 *  guard TaskCard's busy flag provides on the button path, so a double drop
 *  cannot start two close-outs for the same task. */
const closeOutBusy = ref(false);

/**
 * A drop onto Done runs the close-out endpoint, whose two confirmation
 * rejections (0204/#0512 dirty checkout, #0598/#0834 worktree changed after
 * handoff) are answered through dialogs, not toasts. The endpoint writes the
 * store record before throwing, and the app-level `CloseOutDialogs` owner
 * renders it — so this path opens nothing itself and never stacks a second
 * overlay over the card's or drawer's. A generic close-out failure stays with
 * `repo.onError`: the endpoint records it as the task's inline DoneErrorCard,
 * which already carries the plain-English reason and next step.
 */
async function moveDraggedToDone(task: Task): Promise<void> {
  if (closeOutBusy.value) return;
  closeOutBusy.value = true;
  try {
    await repo.completeTask(task);
  } finally {
    closeOutBusy.value = false;
  }
}

function onDraggedMoveError(err: unknown): void {
  // The two dialog-answered types are presented by CloseOutDialogs from the
  // store record the endpoint wrote — including when the task has already
  // left the board (a refresh raced the drop), where the presenter renders
  // the dialog from a minimal id-only stand-in, so toasting here would
  // duplicate it. Everything else reports normally.
  repo.onError(err);
}

function clearDragOver(): void {
  dragDepth = 0;
  dragOver.value = false;
}

window.addEventListener("repoos:board-dragend", clearDragOver);
onUnmounted(() => window.removeEventListener("repoos:board-dragend", clearDragOver));

const barTextColor = computed(() => {
  const hex = collapsedColor.value.replace("#", "");
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? "#0e1220" : "#ffffff";
});

const toggle = () => toggleColumnCollapsed(props.col.id);

/** 0278: a fresh-done task must be visible, not hidden behind a collapsed cap.
 *  The moment the done column first holds an unacked done task, expand it
 *  automatically even if it was collapsed (empty-at-load default). A task the
 *  human already acknowledged, or an old done task, does not trigger this. */
watch(
  () => repo.doneAckCount,
  (n, prev) => {
    if (props.col.id === "done" && n > 0 && prev === 0 && collapsed.value) {
      toggle();
    }
  },
);

/** 0278: when the done column stays collapsed by preference, draw attention to
 *  the unacked fresh-done tasks on the cap count with a done-green badge. */
const unackedBadge = computed(() =>
  props.col.id === "done" && repo.doneAckCount > 0 ? repo.doneAckCount : null,
);
</script>

<template>
  <div
    class="board-col"
    :data-board-column="col.id"
    :class="{
      collapsed,
      scrollable,
      'drag-over': dragOver,
      'drop-invalid': dragOver && dropIsValid === false,
    }"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div
      class="col-head"
      role="button"
      tabindex="0"
      :aria-expanded="!collapsed"
      :style="capStyle"
      @click="toggle"
      @keydown.enter="toggle"
      @keydown.space.prevent="toggle"
    >
      <div v-if="collapsed" class="col-cap">
        <span class="col-cap-count" :style="{ color: barTextColor }">{{ taskCount }}</span>
        <span
          v-if="unackedBadge"
          class="col-cap-ack"
          :title="`${unackedBadge} fresh done task${unackedBadge === 1 ? '' : 's'} to acknowledge`"
          >{{ unackedBadge }}</span
        >
      </div>
      <span
        v-else
        class="cdot"
        :style="{ background: col.color, boxShadow: '0 0 6px ' + col.color }"
      ></span>
      <span class="col-label">{{ col.label }}</span>
      <span v-if="!collapsed" class="col-count">{{ taskCount }}</span>
      <svg class="col-chev" viewBox="0 0 24 24" fill="none">
        <path
          d="m6 9 6 6 6-6"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </div>
    <div ref="bodyEl" class="col-body" @scroll.passive="onScroll">
      <div v-if="leavingTaskName" class="board-ghost" :key="'ghost-' + repo.transitionState?.id">
        Moved to {{ repo.transitionState?.to }}
      </div>
      <div
        v-if="col.id === 'done' && !collapsed && topSpacerStyle"
        :style="topSpacerStyle"
        aria-hidden="true"
      ></div>
      <div
        v-for="t in renderedTasks"
        :key="t.id"
        :data-virtual-task="col.id === 'done' ? t.id : undefined"
        :style="col.id === 'done' ? virtualTaskStyle(t.id) : { flexShrink: 0 }"
      >
        <TaskCard :task="t" :drag-enabled="dragEnabled" :highlighted="props.highlightId === t.id" />
      </div>
      <div
        v-if="col.id === 'done' && !collapsed && bottomSpacerStyle"
        :style="bottomSpacerStyle"
        aria-hidden="true"
      ></div>
      <div v-if="!taskCount" class="col-empty">{{ displayEmpty }}</div>
    </div>
  </div>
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

  <!-- #0507: a drag into the review column asks the same question the
       drawer's Review button does. Both call repo.requestReview, which is the
       only client-side path into `review`. -->
  <ReviewConfirmDialog
    :open="reviewTask !== null"
    :task-label="reviewTask ? `#${reviewTask.id} · ${reviewTask.title}` : ''"
    :busy="false"
    @update:open="(v) => (v ? undefined : closeReviewConfirm())"
    @run-checks="confirmReviewWith(true)"
    @skip-checks="confirmReviewWith(false)"
  />
</template>
