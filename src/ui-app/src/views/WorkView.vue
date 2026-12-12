<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { storeToRefs } from "pinia";
import { Columns3, Eye, EyeOff, Filter, LoaderCircle, Plus, Route, User, X } from "lucide-vue-next";
import { api } from "../api";
import {
  COLUMNS,
  BOARD_SORT_ORDER_OPTIONS,
  useRepoStore,
  columnsWithLabels,
  draftColumnWithLabel,
} from "../stores/repo";
import type { Column, SortOrder } from "../stores/repo";
import { useUiStore } from "../stores/ui";
import { useConfigStore } from "../stores/config";
import { keepSameIds, withoutHiddenTasks } from "../lib/boardVisibility";
import { useBoardKeyboardNav } from "../composables/useBoardKeyboardNav";
import { useResponsiveLayout } from "../composables/useResponsiveLayout";
import {
  collapseAllEmpty,
  expandAll,
  hasExpandedEmptyColumn,
  isColumnCollapsed,
  revealArrivals,
} from "../lib/boardCollapse";
import BoardColumn from "../components/BoardColumn.vue";
import PipelineView from "../components/PipelineView.vue";
import RouteNotice from "../components/RouteNotice.vue";
import Button from "../components/ui/button.vue";
import Select from "../components/ui/select/root.vue";
import SelectContent from "../components/ui/select/content.vue";
import SelectItem from "../components/ui/select/item.vue";
import SelectTrigger from "../components/ui/select/trigger.vue";
import SelectValue from "../components/ui/select/value.vue";
import SelectViewport from "../components/ui/select/viewport.vue";
import IntegrationStatusBar from "../components/IntegrationStatusBar.vue";
import BoardQueueFilters from "../components/BoardQueueFilters.vue";
import BoardQueueSearch from "../components/BoardQueueSearch.vue";
import {
  BOARD_STATUS_FILTER_IDS,
  clearWorkQueueFilterQuery,
  hasActiveWorkQueueFilters,
  ignoredWorkQueueFilterChips,
  matchesWorkQueueFilters,
  readWorkQueueFilters,
  readWorkQueueSort,
  sortWorkQueueTasks,
  withWorkQueueSearch,
  workQueueSortLabel,
} from "../lib/workQueueFilters";
import {
  applyShotPreviewFixture,
  isShotPreviewCaptureActive,
  readShotPreviewFixtureFromLocation,
} from "../lib/shot-preview-fixtures.js";
import { SHOT_PREVIEW_FIXTURE_TASK_ID } from "../../../core/shot-fixtures.js";
import type { Task } from "../types";

const DRAFT_BAR = "#3a4055";

const repo = useRepoStore();
const ui = useUiStore();
const config = useConfigStore();
const route = useRoute();
const { workDir } = storeToRefs(repo);
const { isNarrow } = useResponsiveLayout();
const mobileColumnIndex = ref(0);
const MOBILE_COLUMN_KEY = "repoos.work.mobile-column";
try {
  const saved = localStorage.getItem(MOBILE_COLUMN_KEY);
  if (saved) mobileColumnIndex.value = Number(saved) || 0;
} catch {
  /* ignore storage failures */
}
const mobileBoard = ref<HTMLElement | null>(null);
const mobileFiltersOpen = ref(false);
let mobileSwipeStart: { x: number; y: number; at: number; pointerId: number } | null = null;
let mobileSwipeClickUntil = 0;
const mobileColumns = computed(() => [DRAFT_COL.value, ...labeledColumns.value]);
const mobileActiveColumn = computed(() => mobileColumns.value[mobileColumnIndex.value]);
const mobileSlideIndices = computed(() =>
  Array.from({ length: mobileColumns.value.length + 1 }, (_, index) => index),
);
const mobileParkedCount = computed(
  () => repo.humanTasks.length + repo.heldTasks.length + repo.archivedTasks.length,
);
const mobileActiveLabel = computed(() => mobileActiveColumn.value?.label ?? "Parked");
const mobileActiveCount = computed(() =>
  mobileActiveColumn.value
    ? visibleByStatus(mobileActiveColumn.value.id).length
    : mobileParkedCount.value,
);
function mobileSlideLabel(index: number): string {
  return mobileColumns.value[index]?.label ?? "Parked";
}
function mobileSlideCount(index: number): number {
  const column = mobileColumns.value[index];
  return column ? visibleByStatus(column.id).length : mobileParkedCount.value;
}
function moveMobileColumn(delta: number): void {
  const next = Math.max(0, Math.min(mobileColumns.value.length, mobileColumnIndex.value + delta));
  mobileColumnIndex.value = next;
  try {
    localStorage.setItem(MOBILE_COLUMN_KEY, String(next));
  } catch {
    /* ignore storage failures */
  }
}
function onMobilePointerDown(event: PointerEvent): void {
  if (!event.isPrimary || event.button !== 0) return;
  mobileSwipeStart = {
    x: event.clientX,
    y: event.clientY,
    at: performance.now(),
    pointerId: event.pointerId,
  };
}
function onMobilePointerUp(event: PointerEvent): void {
  const start = mobileSwipeStart;
  mobileSwipeStart = null;
  if (!start || start.pointerId !== event.pointerId) return;
  const dx = event.clientX - start.x;
  const dy = event.clientY - start.y;
  const elapsed = performance.now() - start.at;
  const horizontal = Math.abs(dx);
  const vertical = Math.abs(dy);
  // A short, fast flick should count; otherwise require a clear horizontal
  // intent so ordinary vertical list scrolling never changes columns.
  if (horizontal < (elapsed < 220 ? 16 : 28) || horizontal < vertical * 1.08) return;
  mobileSwipeClickUntil = Date.now() + 500;
  moveMobileColumn(dx < 0 ? 1 : -1);
}
function onMobilePointerCancel(): void {
  mobileSwipeStart = null;
}
function onMobileClickCapture(event: MouseEvent): void {
  if (Date.now() > mobileSwipeClickUntil) return;
  mobileSwipeClickUntil = 0;
  event.preventDefault();
  event.stopPropagation();
}
const mobileFiltersActive = computed(
  () =>
    queueFiltersActive.value || !!boardQueueSort.value || !humanVisible.value || !heldVisible.value,
);
const mobileAreas = computed(() =>
  [
    ...new Set(
      repo.tasks.flatMap((task) =>
        task.areas?.length ? task.areas : task.area ? [task.area] : [],
      ),
    ),
  ].sort(),
);
const mobileStories = computed(() =>
  [
    ...new Set(repo.tasks.map((task) => task.story).filter((story): story is string => !!story)),
  ].sort(),
);
function setMobileFilter(key: string, value: string | boolean): void {
  const query = { ...route.query };
  const stored =
    key === "mine"
      ? value
        ? "1"
        : undefined
      : value === "any" || value === ""
        ? undefined
        : String(value);
  if (stored === undefined) delete query[key];
  else query[key] = stored;
  void router.replace({ query });
}
watch([() => repo.loading, () => repo.tasks.length], ([loading]) => {
  if (
    loading ||
    (() => {
      try {
        return localStorage.getItem(MOBILE_COLUMN_KEY) !== null;
      } catch {
        return false;
      }
    })()
  )
    return;
  const needsUser = mobileColumns.value.findIndex((col) =>
    visibleByStatus(col.id).some((task) => task.needsInput),
  );
  const active = mobileColumns.value.findIndex((col) => col.id === "active");
  const preferred = needsUser >= 0 ? needsUser : Math.max(0, active);
  mobileColumnIndex.value = preferred;
  requestAnimationFrame(() =>
    mobileBoard.value?.scrollTo({ left: preferred * (mobileBoard.value?.clientWidth ?? 0) }),
  );
});

// #1137 review: the phone queue and the phone detail must be derived from the
// same state, never from the URL alone. A `?task=` param that is still being
// fetched (or whose fetch failed) has no drawer yet — hiding the queue on the
// param alone left a blank page and dropped the old loading/not-found shell.
// `phoneTaskParam` excludes the `new` panel (the drawer owns that), and
// `mobileDetailVisible` is true only when a real surface (the drawer, the new
// panel, or the pending/not-found state) is on screen.
const phoneTaskParam = computed<string | null>(() => {
  if (!isNarrow.value || typeof route.query.task !== "string") return null;
  const id = route.query.task.replace(/^#/, "");
  return id && id !== "new" ? id : null;
});
const phoneTaskPending = computed(() => phoneTaskParam.value !== null && ui.active === null);
const mobileDetailVisible = computed(
  () => isNarrow.value && (ui.active !== null || ui.isNew || phoneTaskPending.value),
);

const columnLabels = computed(() => config.columnLabels);
const DRAFT_COL = computed(() => draftColumnWithLabel(columnLabels.value));
const labeledColumns = computed(() => columnsWithLabels(columnLabels.value));
watch(
  () => mobileColumns.value.length,
  (length) => {
    if (mobileColumnIndex.value > length) mobileColumnIndex.value = length;
  },
  { immediate: true },
);

const statusFilter = computed<string | null>(() => {
  const s = route.query.status;
  return typeof s === "string" && (BOARD_STATUS_FILTER_IDS as readonly string[]).includes(s)
    ? s
    : null;
});

const filterCol = computed<Column | null>(() => {
  if (statusFilter.value === "draft") return DRAFT_COL.value;
  return labeledColumns.value.find((c) => c.id === statusFilter.value) ?? null;
});

// ── #0345 Deep-linking: /work?task=<id> opens that task's drawer and
// ?task=new opens the new-task panel. Keep the task and optional tab params
// while the drawer is open so a reload preserves a deep link on every screen
// size. TaskDrawer clears them when the user closes the panel. Other query keys
// (e.g. ?status=) are preserved. A link that arrives through the login round-trip
// survives end-to-end: the router guard redirects with redirect=to.fullPath
// and LoginView restores the full path after sign-in.
//
// #0755: an optional `?tab=<id>` selects the drawer tab when the deep-link
// opens a task — e.g. `/work?task=0755&tab=changes` opens the Changes tab.
// This gives handoff shots a ROUTE that reaches the populated drawer view
// without click steps on placeholder selectors. Unknown tab ids are ignored
// (the drawer keeps its status default), so a stale link degrades gracefully.
const DRAWER_TABS = new Set(["details", "agent", "review", "pm", "changes", "tokens", "debug"]);
function tabFromQuery(raw: unknown): typeof ui.activeTab | null {
  return typeof raw === "string" && DRAWER_TABS.has(raw) ? (raw as typeof ui.activeTab) : null;
}

const router = useRouter();
watch(
  () => {
    const shot =
      typeof window !== "undefined" ? readShotPreviewFixtureFromLocation(window.location) : null;
    return shot === "drawer:postMergeSummary"
      ? repo.tasks.find((task) => task.id === SHOT_PREVIEW_FIXTURE_TASK_ID)
      : undefined;
  },
  (task) => {
    // App.vue applies shot fixtures in its parent mounted hook, after this
    // view's own hook. Watch for the seeded task so the drawer opens reliably.
    if (!task || ui.active) return;
    void ui.openTask(task);
    ui.activeTab = "agent";
  },
  { immediate: true },
);
/**
 * Identifies the newest `?task=` open request. A slow fetch or retry that
 * resolves after the param changed (or after Return to Work) must not open a
 * stale task or leave the phone detail stuck on its loading shell.
 */
let taskOpenRequest = 0;
/**
 * The `?task=` id that could not be loaded (deleted, never existed, or the
 * server refused it). Drives the desktop "isn't on this board" notice; the
 * phone shell has its own "Task unavailable" surface.
 */
const missingTaskId = ref<string | null>(null);
watch(
  () => route.query.task,
  (v, previous) => {
    if (typeof v !== "string" || !v) {
      taskOpenRequest++;
      missingTaskId.value = null;
      ui.activeDetailLoading = false;
      if (isNarrow.value && typeof previous === "string" && !ui.isNew) ui.close();
      return;
    }
    void openFromTaskParam(v);
  },
  { immediate: true },
);
// A ?tab= change while the same task stays selected (a deep link followed from
// an already-open phone detail) must still move the shared drawer to that tab.
watch(
  () => route.query.tab,
  (raw) => {
    if (typeof route.query.task !== "string" || !ui.active) return;
    const tab = tabFromQuery(raw);
    if (tab) ui.activeTab = tab;
  },
);

async function clearTaskParam(): Promise<void> {
  const query = { ...route.query };
  delete query.task;
  delete query.tab;
  await router.replace({ query });
}

/** Leave the phone loading/not-found shell and go back to the queue. */
async function returnToQueue(): Promise<void> {
  await clearTaskParam();
}

async function openFromTaskParam(raw: string): Promise<void> {
  const request = ++taskOpenRequest;
  missingTaskId.value = null;
  if (raw === "new") {
    ui.openNewTask();
    return;
  }
  const id = raw.replace(/^#/, "");
  // Shot capture can mount this view before App.vue's onMounted applies the
  // fixture — seed client state first so ?task=9999 never hits the API (#0817).
  if (typeof window !== "undefined" && isShotPreviewCaptureActive(window.location)) {
    const shotFixture = readShotPreviewFixtureFromLocation(window.location);
    if (shotFixture && repo.health?.isPreviewBuild) {
      applyShotPreviewFixture(repo, shotFixture);
    }
  }
  // The board index is loaded before this view mounts (App.vue gates the
  // router on repo.init()), so the task is normally already local. A local
  // miss means the id is off-board (deleted, or an index that drifted) —
  // settle it with one direct fetch before giving up on an unknown id.
  const local = repo.tasks.find((t) => t.id === id);
  if (local) {
    // Open from the board copy now; openTask's background refresh must not
    // delay clearing the URL (a refresh while the param lingers would
    // re-open the panel).
    void ui.openTask(local);
  } else if (typeof window !== "undefined" && isShotPreviewCaptureActive(window.location)) {
    // Fixture-only id during capture — never request a missing task from the API.
    return;
  } else {
    ui.activeDetailLoading = true;
    try {
      const fetched = await api<Task>(`/api/tasks/${encodeURIComponent(id)}`);
      // A newer open request (or Return to Work) won while this fetch ran.
      if (request !== taskOpenRequest) return;
      ui.open(fetched);
    } catch {
      // Unknown id — leave the param in place so the broken link stays
      // inspectable, and let the phone shell offer Return to Work instead of a
      // blank page. Desktop gets the same way back through `missingTaskId`.
      // The request token keeps a stale failure from clearing a newer
      // request's loading state.
      if (request === taskOpenRequest) missingTaskId.value = id;
      return;
    } finally {
      if (request === taskOpenRequest) ui.activeDetailLoading = false;
    }
  }
  // #0755: a deep-linked tab wins over the status default set by `open`, so
  // `/work?task=0755&tab=changes` lands on the Changes tab.
  const tab = tabFromQuery(route.query.tab);
  if (tab) ui.activeTab = tab;
  if (typeof window !== "undefined") {
    const shot = readShotPreviewFixtureFromLocation(window.location);
    const statusShot =
      shot === "drawer:statusDetails" ||
      shot === "drawer:held" ||
      (tab === "debug" && shot === "closeOut:uploading");
    if (statusShot) {
      ui.activeTab = "debug";
      ui.debugView = "status";
    }
  }
}

// ── #1141 Show/hide human and held tasks ───────────────────────────────
// The parked lists below the board keep every human/held task reachable, but
// those categories can also clutter the board columns. Two independent header
// toggles filter them out of the queue lists without touching status or
// assignment semantics; the choice persists like the parked-list open states.
// Defaults are visible so the board looks exactly as it did before.
const HUMAN_VISIBLE_KEY = "repoos.work.humanVisible";
const HELD_VISIBLE_KEY = "repoos.work.heldVisible";
function readCategoryVisible(key: string): boolean {
  try {
    return localStorage.getItem(key) !== "0";
  } catch {
    return true;
  }
}
function persistCategoryVisible(key: string, visible: boolean): void {
  try {
    localStorage.setItem(key, visible ? "1" : "0");
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}
const humanVisible = ref(readCategoryVisible(HUMAN_VISIBLE_KEY));
const heldVisible = ref(readCategoryVisible(HELD_VISIBLE_KEY));
function toggleHumanVisible(): void {
  humanVisible.value = !humanVisible.value;
  persistCategoryVisible(HUMAN_VISIBLE_KEY, humanVisible.value);
}
function toggleHeldVisible(): void {
  heldVisible.value = !heldVisible.value;
  persistCategoryVisible(HELD_VISIBLE_KEY, heldVisible.value);
}

/** Ids of the tasks the two header filters currently hide. Membership is the
 *  same as the parked lists (human: not done/archived; held: an active hold on
 *  a live task), so what a filter removes is exactly what its bottom-left list
 *  would show. The categories are independent: each toggle only adds its own
 *  ids, and an overlap (a human task that is also held) hides until the task is
 *  visible in both categories again. */
let hiddenIds: ReadonlySet<string> = new Set();
const hiddenTaskIds = computed<ReadonlySet<string>>(() => {
  const ids = new Set<string>();
  if (!humanVisible.value) for (const t of repo.humanTasks) ids.add(t.id);
  if (!heldVisible.value) for (const t of repo.heldTasks) ids.add(t.id);
  // Same ids as last time: return the old Set so the board does not re-render.
  hiddenIds = keepSameIds(ids, hiddenIds);
  return hiddenIds;
});

// ── #1257 Queue search and quick filters on the board ─────────────────
// The phone queue writes search and quick filters to the URL (#1138). A
// phone-width session or a shared link can carry them to a wider screen, so the
// board applies the same filters and shows quick-filter chips with a clear
// control. At 720px and up the board also has a search box (#1259) that writes
// `q` to the same URL key, so a search set on a wide screen survives a reload.
const queueFilters = computed(() => readWorkQueueFilters(route.query));
const queueFiltersActive = computed(() => hasActiveWorkQueueFilters(queueFilters.value));
const ignoredQueueFilters = computed(() => ignoredWorkQueueFilterChips(route.query));
/** The queue's sort (`sort=newest|oldest`), applied to every column. Absent, the
 *  board keeps its own Sort control. */
const boardQueueSort = computed(() => readWorkQueueSort(route.query));
/**
 * The bar shows for an applied quick filter or sort, or a URL value that was not
 * applied. A search alone never shows it: the search box has its own
 * clear (x) button, and a bar that appeared with only "Clear filters" took a full
 * row and shifted the columns down.
 */
const queueBarVisible = computed(
  () =>
    hasActiveWorkQueueFilters({ ...queueFilters.value, query: "" }) ||
    boardQueueSort.value !== null ||
    ignoredQueueFilters.value.length > 0,
);
function clearQueueFilters(): void {
  void router.replace({ query: clearWorkQueueFilterQuery(route.query) });
}
/** A URL sort, applied or ignored, overrides the Sort control, so picking a sort
 *  here drops the URL's and the control takes effect. */
function setBoardSortOrder(order: SortOrder): void {
  repo.setSortOrder(order);
  if (route.query.sort !== undefined) {
    void router.replace({ query: { ...route.query, sort: undefined } });
  }
}

function setQueueSearch(text: string): void {
  void router.replace({ query: withWorkQueueSearch(route.query, text) });
}
/** The board's per-status task list with the queue filters, the URL sort and the
 *  hidden categories applied. */
function visibleByStatus(status: string): Task[] {
  const filters = queueFilters.value;
  const tasks = repo.byStatus(status);
  const matching = queueFiltersActive.value
    ? tasks.filter((t) => matchesWorkQueueFilters(t, filters))
    : tasks;
  const ordered = boardQueueSort.value
    ? sortWorkQueueTasks(matching, boardQueueSort.value)
    : matching;
  return withoutHiddenTasks(ordered, hiddenTaskIds.value);
}

// ── #0290 Keyboard navigation over the board ─────────────────────────────
// The board is the primary task list. Reconstruct the flat, DOM-ordered list
// of visible cards (columns render top-to-bottom in this same order) so the
// keyboard highlight index mirrors exactly what is on screen. Collapsed
// columns are skipped so the highlight never lands on a hidden row (req 3).
const visibleTasks = computed<Task[]>(() => {
  const order = statusFilter.value
    ? [filterCol.value!]
    : [DRAFT_COL.value, ...labeledColumns.value];
  const out: Task[] = [];
  for (const col of order) {
    // In the filtered single-column view the column is force-expanded, so it is
    // always on screen even if its id sits in the persisted collapse set.
    if (!statusFilter.value && isColumnCollapsed(col.id)) continue;
    out.push(...visibleByStatus(col.id));
  }
  return out;
});

const boardEl = ref<HTMLElement | null>(null);
const boardKey = useBoardKeyboardNav({
  containerRef: boardEl,
  tasks: visibleTasks,
  open: ui.openTask,
  enabled: computed(() => ui.keyboardNavEnabled),
  panelOpen: computed(() => !!ui.active),
  closePanel: ui.close,
});

// ── #0328 Bulk collapse toggle + auto-open on arrival ────────────────────
// Board columns in render order. The draft column is rendered separately from
// COLUMNS, so it is listed explicitly (same iteration pattern as
// applyCollapseDefaults).
const BOARD_IDS = computed<readonly string[]>(() => [
  "draft",
  ...labeledColumns.value.map((c) => c.id),
]);

/** True when every empty column is already collapsed — the toggle's two
 *  states swap between "collapse the empty columns" and "expand all columns".
 *  With no empty columns at all this is vacuously true, so the button acts as
 *  "expand all". Reads the shared collapse ref, so it flips the moment any
 *  column is toggled, bulk-collapsed, or auto-opened. "Empty" means empty on
 *  screen, so the #1141 category filters count: hiding the last visible task
 *  in a column makes it collapsible. */
const allEmptyCollapsed = computed(() => !hasExpandedEmptyColumn(visibleByStatus, BOARD_IDS.value));

function toggleEmptyColumns(): void {
  if (allEmptyCollapsed.value) expandAll(BOARD_IDS.value);
  else collapseAllEmpty(visibleByStatus, BOARD_IDS.value);
}

// A task arriving in a collapsed column must be visible, whatever moved it
// there (drag-and-drop, a task-panel action, or an SSE update from another
// client): watch the live per-status counts and auto-open every column whose
// count transitions 0 → ≥1. Gated on the initial load so first-load collapse
// state stays applyCollapseDefaults' job — init() recounts while `loading` is
// still true, so that first transition never reaches revealArrivals. A
// column that merely becomes empty is never auto-closed (one-directional).
const countsSnapshot = computed<Record<string, number>>(() => ({ ...repo.counts }));
watch(countsSnapshot, (now, prev) => {
  if (repo.loading) return;
  revealArrivals(prev ?? {}, now);
});

// ── #0657 Archived list ────────────────────────────────────────────────
// Parked tasks live below the board, minimised by default, with a live count.
// The expanded state persists like the board's column-collapse preference.
const ARCHIVED_EXPANDED_KEY = "repoos.work.archivedExpanded";
function readArchivedExpanded(): boolean {
  try {
    return localStorage.getItem(ARCHIVED_EXPANDED_KEY) === "1";
  } catch {
    return false;
  }
}
const archivedExpanded = ref(readArchivedExpanded());
function toggleArchived(): void {
  archivedExpanded.value = !archivedExpanded.value;
  try {
    localStorage.setItem(ARCHIVED_EXPANDED_KEY, archivedExpanded.value ? "1" : "0");
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}
function openArchived(task: Task): void {
  void ui.openTask(task);
}

// ── #0816 Human list ───────────────────────────────────────────────────
// Tasks assigned to a person, beside the Archived list and working the same
// way. The count and rows use the violet person glyph from the card's human
// chip so the list reads as "the cards with that chip, all in one place".
const HUMAN_EXPANDED_KEY = "repoos.work.humanExpanded";
function readHumanExpanded(): boolean {
  try {
    return localStorage.getItem(HUMAN_EXPANDED_KEY) === "1";
  } catch {
    return false;
  }
}
const humanExpanded = ref(readHumanExpanded());
function toggleHuman(): void {
  humanExpanded.value = !humanExpanded.value;
  try {
    localStorage.setItem(HUMAN_EXPANDED_KEY, humanExpanded.value ? "1" : "0");
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}
function openHuman(task: Task): void {
  void ui.openTask(task);
}

// ── #1035 Pipeline | Board toggle ─────────────────────────────────────
// Board stays the default and is unchanged; the last choice persists per
// user in localStorage, mirroring the Inputs page List | Board switch.
type WorkViewMode = "pipeline" | "board";
const WORK_VIEW_STORAGE_KEY = "repoos.work.view-mode";
const viewMode = ref<WorkViewMode>("board");
function loadWorkViewMode(): void {
  try {
    viewMode.value =
      localStorage.getItem(WORK_VIEW_STORAGE_KEY) === "pipeline" ? "pipeline" : "board";
  } catch {
    viewMode.value = "board";
  }
}
function setWorkViewMode(mode: WorkViewMode): void {
  viewMode.value = mode;
  try {
    localStorage.setItem(WORK_VIEW_STORAGE_KEY, mode);
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}
onMounted(loadWorkViewMode);
// Shot captures must land on the track even when the stored preference is
// board-first (`board:pipeline`, `pipeline:*`, or `/work?tab=pipeline`).
// `?shotState=` is enough to force the track before /api/health returns
// `isPreviewBuild` — waiting on health left pipeline shots on the board (#1054).
const effectiveView = computed<WorkViewMode>(() => {
  const shot =
    typeof route.query.shotState === "string"
      ? route.query.shotState
      : readShotPreviewFixtureFromLocation(
          typeof window !== "undefined" ? window.location : { search: "" },
        );
  const captureActive =
    typeof window !== "undefined" && isShotPreviewCaptureActive(window.location);
  if (captureActive) {
    if (shot === "board:pipeline" || shot?.startsWith("pipeline:")) return "pipeline";
    if (route.query.tab === "pipeline") return "pipeline";
  } else if (repo.health?.isPreviewBuild && shot === "board:pipeline") {
    return "pipeline";
  }
  return viewMode.value;
});

// ── #0960 Held list ───────────────────────────────────────────────────
// Tasks parked out of ALL automation live in a collapsible list beside the
// Archived/Human lists, so a hold is visible from the board at a glance. The
// count and rows reuse the violet "Held" cue from the card badge.
const HELD_EXPANDED_KEY = "repoos.work.heldExpanded";
function readHeldExpanded(): boolean {
  try {
    return localStorage.getItem(HELD_EXPANDED_KEY) === "1";
  } catch {
    return false;
  }
}
const heldExpanded = ref(readHeldExpanded());
function toggleHeld(): void {
  heldExpanded.value = !heldExpanded.value;
  try {
    localStorage.setItem(HELD_EXPANDED_KEY, heldExpanded.value ? "1" : "0");
  } catch {
    /* ignore quota / privacy-mode failures */
  }
}
function openHeld(task: Task): void {
  void ui.openTask(task);
}
</script>

<template>
  <!-- #1130: the two Work compositions are mutually exclusive by viewport.
       `v-else` used to chain to the old mobile detail, so on a phone with no
       task open the desktop board mounted underneath the mobile queue and
       painted over it. Keep the narrow branch in its own v-if so exactly one
       queue ever renders.

       #1137: the phone task detail is the shared TaskDrawer mounted by App.vue,
       so every entry point renders the same component. WorkView only owns the
       queue here; the ?task= watcher still opens the drawer and applies ?tab=. -->
  <template v-if="isNarrow">
    <main v-show="!mobileDetailVisible" class="mobile-board-page" data-testid="mobile-work-queue">
      <header class="mobile-board-head">
        <div class="mobile-column-title">
          <span class="mobile-column-label">{{ mobileActiveLabel }}</span>
          <span class="mobile-column-count">{{ mobileActiveCount }}</span>
        </div>
        <div class="mobile-board-actions">
          <Button
            variant="outline"
            size="icon"
            aria-label="Open filters"
            :aria-pressed="mobileFiltersActive"
            :class="{ 'mobile-filter-active': mobileFiltersActive }"
            data-testid="mobile-filter-button"
            @click="mobileFiltersOpen = true"
            ><Filter
          /></Button>
          <Button
            variant="accent"
            size="icon"
            class="mobile-add-task"
            aria-label="New task"
            data-testid="mobile-new-task"
            @click="ui.openNewTask()"
            ><Plus
          /></Button>
        </div>
      </header>
      <div class="mobile-column-position" aria-label="Board columns">
        <button
          v-for="index in mobileSlideIndices"
          :key="index"
          type="button"
          :aria-label="`${mobileSlideLabel(index)}, ${mobileSlideCount(index)} tasks`"
          :aria-current="index === mobileColumnIndex ? 'step' : undefined"
          :class="{ active: index === mobileColumnIndex }"
          @click="moveMobileColumn(index - mobileColumnIndex)"
        ></button>
      </div>
      <div
        ref="mobileBoard"
        class="mobile-board-track"
        data-testid="mobile-board-track"
        @pointerdown="onMobilePointerDown"
        @pointerup="onMobilePointerUp"
        @pointercancel="onMobilePointerCancel"
        @click.capture="onMobileClickCapture"
      >
        <section
          v-for="(col, index) in mobileColumns"
          :key="col.id"
          class="mobile-board-slide"
          :data-mobile-column="col.id"
          :aria-hidden="index !== mobileColumnIndex"
          :style="{ transform: `translateX(${(index - mobileColumnIndex) * 100}%)` }"
        >
          <BoardColumn
            :col="col"
            :bar-color="col.id === 'draft' ? DRAFT_BAR : ''"
            :tasks="visibleByStatus(col.id)"
            force-expand
            :highlight-id="boardKey.highlightId.value"
          />
        </section>
        <section
          class="mobile-board-slide mobile-parked-slide"
          aria-label="Held and human tasks"
          :aria-hidden="mobileColumnIndex !== mobileColumns.length"
          :style="{ transform: `translateX(${(mobileColumns.length - mobileColumnIndex) * 100}%)` }"
        >
          <div class="parked-lists mobile-parked-lists">
            <button
              v-if="repo.humanTasks.length"
              type="button"
              class="human-toggle"
              :aria-expanded="humanExpanded"
              @click="toggleHuman"
            >
              Human ({{ repo.humanTasks.length }})
            </button>
            <button
              v-if="repo.heldTasks.length"
              type="button"
              class="held-toggle"
              :aria-expanded="heldExpanded"
              @click="toggleHeld"
            >
              Held ({{ repo.heldTasks.length }})
            </button>
            <button
              v-if="repo.archivedTasks.length"
              type="button"
              class="archived-toggle"
              @click="toggleArchived"
            >
              Archived ({{ repo.archivedTasks.length }})
            </button>
            <button
              v-for="task in humanExpanded ? repo.humanTasks : []"
              :key="task.id"
              type="button"
              class="mobile-parked-task"
              @click="ui.openTask(task)"
            >
              #{{ task.id }} · {{ task.title }} <span>{{ task.status }}</span>
            </button>
            <button
              v-for="task in heldExpanded ? repo.heldTasks : []"
              :key="task.id"
              type="button"
              class="mobile-parked-task"
              @click="ui.openTask(task)"
            >
              #{{ task.id }} · {{ task.title }} <span>{{ task.status }}</span>
            </button>
            <button
              v-for="task in archivedExpanded ? repo.archivedTasks : []"
              :key="task.id"
              type="button"
              class="mobile-parked-task"
              @click="ui.openTask(task)"
            >
              #{{ task.id }} · {{ task.title }} <span>{{ task.status }}</span>
            </button>
          </div>
        </section>
      </div>
    </main>
    <Teleport to="body">
      <div
        v-if="mobileFiltersOpen"
        class="mobile-work-filter-layer"
        data-overlay-layer="floating"
        data-testid="mobile-filter-sheet"
      >
        <button
          class="mobile-filter-scrim"
          aria-label="Close filters"
          @click="mobileFiltersOpen = false"
        ></button>
        <section
          class="mobile-filter-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="Search and filters"
        >
          <header>
            <h2>Search and filters</h2>
            <button type="button" aria-label="Close filters" @click="mobileFiltersOpen = false">
              <X />
            </button>
          </header>
          <BoardQueueSearch
            :model-value="queueFilters.query"
            @update:model-value="setQueueSearch"
          />
          <div class="mobile-quick-filters">
            <span>Priority</span>
            <div>
              <button
                v-for="priority in ['p0', 'p1', 'p2', 'p3']"
                :key="priority"
                type="button"
                :aria-pressed="queueFilters.priority === priority"
                @click="
                  setMobileFilter('priority', queueFilters.priority === priority ? '' : priority)
                "
              >
                {{ priority.toUpperCase() }}
              </button>
            </div>
            <label
              >Area
              <Select
                :model-value="queueFilters.area"
                @update:model-value="(value) => setMobileFilter('area', String(value))"
                ><SelectTrigger aria-label="Filter by area"><SelectValue /></SelectTrigger
                ><SelectContent position="popper"
                  ><SelectViewport
                    ><SelectItem value="any">Any area</SelectItem
                    ><SelectItem v-for="area in mobileAreas" :key="area" :value="area">{{
                      area
                    }}</SelectItem></SelectViewport
                  ></SelectContent
                ></Select
              ></label
            >
            <label
              >Story
              <Select
                :model-value="queueFilters.story"
                @update:model-value="(value) => setMobileFilter('story', String(value))"
                ><SelectTrigger aria-label="Filter by story"><SelectValue /></SelectTrigger
                ><SelectContent position="popper"
                  ><SelectViewport
                    ><SelectItem value="any">Any story</SelectItem
                    ><SelectItem v-for="story in mobileStories" :key="story" :value="story">{{
                      story
                    }}</SelectItem></SelectViewport
                  ></SelectContent
                ></Select
              ></label
            >
            <button
              type="button"
              :aria-pressed="queueFilters.mine"
              @click="setMobileFilter('mine', !queueFilters.mine)"
            >
              Assigned to you
            </button>
          </div>
          <Select
            :model-value="boardQueueSort ? null : repo.sortOrder"
            @update:model-value="(v) => setBoardSortOrder(v as SortOrder)"
            ><SelectTrigger aria-label="Sort tasks"
              ><SelectValue
                :placeholder="
                  boardQueueSort ? workQueueSortLabel(boardQueueSort) : undefined
                " /></SelectTrigger
            ><SelectContent position="popper"
              ><SelectViewport
                ><SelectItem
                  v-for="o in BOARD_SORT_ORDER_OPTIONS"
                  :key="o.value"
                  :value="o.value"
                  >{{ o.label }}</SelectItem
                ></SelectViewport
              ></SelectContent
            ></Select
          >
          <div class="mobile-filter-toggles">
            <button type="button" :aria-pressed="humanVisible" @click="toggleHumanVisible">
              {{ humanVisible ? "Hide" : "Show" }} human tasks</button
            ><button type="button" :aria-pressed="heldVisible" @click="toggleHeldVisible">
              {{ heldVisible ? "Hide" : "Show" }} held tasks
            </button>
          </div>
          <BoardQueueFilters
            v-if="queueBarVisible"
            :filters="queueFilters"
            :sort="boardQueueSort"
            :ignored="ignoredQueueFilters"
            @clear="clearQueueFilters"
          />
          <Button
            variant="outline"
            :disabled="!mobileFiltersActive"
            @click="
              clearQueueFilters();
              humanVisible = true;
              heldVisible = true;
            "
            >Reset filters</Button
          >
          <Button variant="accent" @click="mobileFiltersOpen = false"
            >Show {{ repo.total }} tasks</Button
          >
        </section>
      </div>
    </Teleport>
    <!-- #1137 review: a `?task=` link can point at a task that is still being
         fetched or is gone. The shared drawer only exists once `ui.active`
         resolves, so keep the old phone loading/not-found surface here rather
         than hiding the queue and leaving a blank page. -->
    <main
      v-if="phoneTaskPending"
      class="mobile-detail-state"
      data-testid="mobile-task-detail-state"
      role="status"
    >
      <LoaderCircle
        v-if="ui.activeDetailLoading"
        class="mobile-detail-spinner"
        aria-hidden="true"
      />
      <h1>{{ ui.activeDetailLoading ? "Loading task…" : "Task unavailable" }}</h1>
      <p v-if="!ui.activeDetailLoading">
        This task could not be loaded. Return to the queue and try again.
      </p>
      <Button v-if="!ui.activeDetailLoading" variant="outline" @click="returnToQueue"
        >Return to Work</Button
      >
    </main>
  </template>
  <div
    v-else
    class="work-page"
    :data-board-settled="
      repo.loading || (!repo.boardLoaded && !repo.boardLoadError) ? undefined : 'true'
    "
    :data-board-error="repo.boardLoadError || undefined"
  >
    <RouteNotice
      v-if="missingTaskId"
      title="This task isn't on the board"
      :message="`Task #${missingTaskId} could not be found. It may have been deleted, or the link may be mistyped.`"
      data-testid="work-task-missing"
    >
      <Button variant="outline" @click="returnToQueue">Back to Work</Button>
    </RouteNotice>
    <div class="work-header">
      <div class="work-header-copy">
        <div class="page-title">Work Queue</div>
        <div class="page-desc" style="margin: 3px 0 0">
          Repo-native tasks ·
          <span class="mono" style="color: var(--cyan)">{{ workDir }}/*.md</span>
        </div>
      </div>
      <div class="work-header-actions">
        <div class="work-header-search-controls">
          <BoardQueueSearch
            v-if="effectiveView === 'board'"
            :model-value="queueFilters.query"
            @update:model-value="setQueueSearch"
          />
          <div
            v-if="effectiveView === 'board'"
            class="view-toggle queue-visibility"
            role="group"
            aria-label="Show or hide human and held tasks"
          >
            <button
              type="button"
              class="queue-visibility-btn"
              :class="{ active: humanVisible }"
              :aria-pressed="humanVisible"
              :aria-label="humanVisible ? 'Hide human-assigned tasks' : 'Show human-assigned tasks'"
              data-testid="toggle-human-visibility"
              @click="toggleHumanVisible"
            >
              <EyeOff v-if="!humanVisible" class="size-3.5" aria-hidden="true" />
              <Eye v-else class="size-3.5" aria-hidden="true" />
              <span>Human</span>
            </button>
            <button
              type="button"
              class="queue-visibility-btn"
              :class="{ active: heldVisible }"
              :aria-pressed="heldVisible"
              :aria-label="heldVisible ? 'Hide held tasks' : 'Show held tasks'"
              data-testid="toggle-held-visibility"
              @click="toggleHeldVisible"
            >
              <EyeOff v-if="!heldVisible" class="size-3.5" aria-hidden="true" />
              <Eye v-else class="size-3.5" aria-hidden="true" />
              <span>Held</span>
            </button>
          </div>
        </div>
        <Button
          v-if="!statusFilter && effectiveView === 'board'"
          variant="outline"
          size="icon"
          class="h-[34px] w-[34px] rounded-[9px]"
          :title="allEmptyCollapsed ? 'Expand all columns' : 'Collapse empty columns'"
          :aria-label="allEmptyCollapsed ? 'Expand all columns' : 'Collapse empty columns'"
          @click="toggleEmptyColumns"
        >
          <svg v-if="allEmptyCollapsed" viewBox="0 0 24 24" fill="none" class="size-4">
            <path
              d="m9 6-4 6 4 6M15 6l4 6-4 6"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          <svg v-else viewBox="0 0 24 24" fill="none" class="size-4">
            <path
              d="m5 6 4 6-4 6M19 6l-4 6 4 6"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </Button>
        <Select
          v-if="effectiveView === 'board'"
          :model-value="boardQueueSort ? null : repo.sortOrder"
          @update:model-value="(v) => setBoardSortOrder(v as SortOrder)"
        >
          <SelectTrigger class="h-[34px] w-[210px] rounded-[9px] px-[11px]">
            <!-- A URL sort is not one of the store's options, so the control shows it as its placeholder. -->
            <SelectValue
              :placeholder="boardQueueSort ? workQueueSortLabel(boardQueueSort) : undefined"
            />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectViewport class="min-w-[var(--radix-select-trigger-width)]">
              <SelectItem v-for="o in BOARD_SORT_ORDER_OPTIONS" :key="o.value" :value="o.value">{{
                o.label
              }}</SelectItem>
            </SelectViewport>
          </SelectContent>
        </Select>
        <div class="view-toggle" role="group" aria-label="Work view">
          <button
            type="button"
            class="view-toggle-btn"
            :class="{ active: effectiveView === 'pipeline' }"
            :aria-pressed="effectiveView === 'pipeline'"
            @click="setWorkViewMode('pipeline')"
          >
            <Route class="size-3.5" /><span>Pipeline</span>
          </button>
          <button
            type="button"
            class="view-toggle-btn"
            :class="{ active: effectiveView === 'board' }"
            :aria-pressed="effectiveView === 'board'"
            @click="setWorkViewMode('board')"
          >
            <Columns3 class="size-3.5" /><span>Board</span>
          </button>
        </div>
        <Button variant="accent" class="new-btn" @click="ui.openNewTask()">
          <svg viewBox="0 0 24 24" fill="none">
            <path
              d="M12 5v14M5 12h14"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            />
          </svg>
          New task
        </Button>
      </div>
    </div>

    <div v-if="statusFilter && effectiveView === 'board'" class="filter-bar">
      <span class="filter-chip">
        <span
          class="cdot"
          :style="{ background: filterCol!.color, boxShadow: '0 0 6px ' + filterCol!.color }"
        ></span>
        {{ filterCol!.label }} · {{ visibleByStatus(statusFilter).length }}
      </span>
      <router-link to="/work" class="filter-clear">Show all statuses</router-link>
    </div>

    <!-- The pipeline neither filters nor searches, so it shows neither the search
         box nor this bar; the URL values are kept for when the user returns to Board. -->
    <BoardQueueFilters
      v-if="queueBarVisible && effectiveView === 'board'"
      :filters="queueFilters"
      :sort="boardQueueSort"
      :ignored="ignoredQueueFilters"
      :applied="effectiveView === 'board'"
      @clear="clearQueueFilters"
    />

    <PipelineView v-show="effectiveView === 'pipeline'" />

    <section
      v-if="effectiveView === 'board' && !repo.loading && repo.boardLoadError"
      class="work-load-error"
      role="alert"
      data-testid="work-load-error"
    >
      <div>
        <h2>Couldn't load this project's tasks</h2>
        <p>{{ repo.boardLoadError }}</p>
        <p>Check that the RepoOS server is running, then retry.</p>
      </div>
      <Button variant="outline" @click="repo.refresh().catch(() => {})">Retry</Button>
    </section>
    <section
      v-else-if="
        effectiveView === 'board' &&
        !repo.loading &&
        !repo.boardLoadError &&
        repo.total === 0 &&
        !statusFilter
      "
      class="work-empty-state"
      aria-labelledby="work-empty-title"
      data-testid="work-empty-state"
    >
      <div class="work-empty-mark" aria-hidden="true">＋</div>
      <div>
        <h2 id="work-empty-title">Start this project with a task</h2>
        <p>Add the first task to give your team a clear place to begin.</p>
      </div>
      <Button variant="accent" @click="ui.openNewTask()">Create a task</Button>
    </section>

    <div v-show="effectiveView === 'board'" ref="boardEl" class="board">
      <template v-if="statusFilter">
        <BoardColumn
          :col="filterCol!"
          :bar-color="filterCol!.id === 'draft' ? DRAFT_BAR : ''"
          :tasks="visibleByStatus(filterCol!.id)"
          force-expand
          :drag-enabled="false"
          :highlight-id="boardKey.highlightId.value"
        />
      </template>
      <template v-else>
        <BoardColumn
          :col="DRAFT_COL"
          :bar-color="DRAFT_BAR"
          :tasks="visibleByStatus(DRAFT_COL.id)"
          :highlight-id="boardKey.highlightId.value"
        />
        <BoardColumn
          v-for="col in labeledColumns"
          :key="col.id"
          :col="col"
          :tasks="visibleByStatus(col.id)"
          :highlight-id="boardKey.highlightId.value"
        />
      </template>
    </div>

    <section
      v-if="
        effectiveView === 'board' &&
        !statusFilter &&
        (repo.humanTasks.length || repo.archivedTasks.length || repo.heldTasks.length)
      "
      class="parked-lists"
    >
      <div class="parked-toggles">
        <button
          v-if="repo.humanTasks.length"
          type="button"
          class="human-toggle"
          :aria-expanded="humanExpanded"
          data-tip="Every task assigned to a human"
          @click="toggleHuman"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            class="human-chevron"
            :class="{ open: humanExpanded }"
          >
            <path
              d="m9 6 6 6-6 6"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          <User class="human-toggle-icon" aria-hidden="true" />
          Human ({{ repo.humanTasks.length }})
        </button>
        <button
          v-if="repo.heldTasks.length"
          type="button"
          class="held-toggle"
          :aria-expanded="heldExpanded"
          data-tip="Tasks parked out of ALL automation (repoos hold)"
          @click="toggleHeld"
        >
          <svg viewBox="0 0 24 24" fill="none" class="held-chevron" :class="{ open: heldExpanded }">
            <path
              d="m9 6 6 6-6 6"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          Held ({{ repo.heldTasks.length }})
        </button>
        <button
          v-if="repo.archivedTasks.length"
          type="button"
          class="archived-toggle"
          :aria-expanded="archivedExpanded"
          @click="toggleArchived"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            class="archived-chevron"
            :class="{ open: archivedExpanded }"
          >
            <path
              d="m9 6 6 6-6 6"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          Archived ({{ repo.archivedTasks.length }})
        </button>
      </div>
      <ul v-if="humanExpanded && repo.humanTasks.length" class="human-rows">
        <li v-for="t in repo.humanTasks" :key="t.id">
          <button type="button" class="human-row" @click="openHuman(t)">
            <User class="human-row-icon" aria-hidden="true" />
            <span class="mono human-id">#{{ t.id }}</span>
            <span class="human-title">{{ t.title }}</span>
            <span class="human-status">{{ t.status }}</span>
          </button>
        </li>
      </ul>
      <ul v-if="heldExpanded && repo.heldTasks.length" class="held-rows">
        <li v-for="t in repo.heldTasks" :key="t.id">
          <button type="button" class="held-row" @click="openHeld(t)">
            <span class="mono held-id">#{{ t.id }}</span>
            <span class="held-title">{{ t.title }}</span>
            <span v-if="t.holdReason" class="held-reason">{{ t.holdReason }}</span>
            <span class="held-status">{{ t.status }}</span>
          </button>
        </li>
      </ul>
      <ul v-if="archivedExpanded && repo.archivedTasks.length" class="archived-rows">
        <li v-for="t in repo.archivedTasks" :key="t.id">
          <button type="button" class="archived-row" @click="openArchived(t)">
            <span class="mono archived-id">#{{ t.id }}</span>
            <span class="archived-title">{{ t.title }}</span>
            <span class="archived-status">{{ t.status }}</span>
          </button>
        </li>
      </ul>
    </section>

    <div class="ibar-spacer" aria-hidden="true"></div>
  </div>

  <!-- The integration bar is Work's ambient pipeline status, not part of the
       desktop board. Keeping it outside the desktop-only branch means the
       phone layout still shows it; its own narrow CSS floats it above the
       bottom tab bar and the queue reserves end clearance below.
       `page-fixed-layer` keeps the shared `.main` page padding off this fixed
       wrapper: padding here grows the box upward and detached the bar from the
       viewport bottom (#1136). -->
  <IntegrationStatusBar class="ibar-outer page-fixed-layer" />
</template>

<style scoped>
.work-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  /* Wrap the actions under the title when the row is too narrow, instead of
     overflowing: runner browsers render wider fonts than a Mac (#1278). */
  flex-wrap: wrap;
  gap: 16px;
  margin-bottom: 20px;
}
.work-header-copy {
  /* Keep the title at its natural width (#1278 review): a fixed 132px column made
     "Work Queue" wrap even on a wide screen. The description may wrap instead. */
  flex: 0 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}
.work-header-copy .page-title {
  white-space: nowrap;
}
.work-header-actions {
  display: flex;
  flex: 1 1 320px;
  min-width: 0;
  align-items: center;
  /* Not flex-end (#1278): Radix renders a hidden native <select> for the sort
     control, and with flex-end its static position sits past the right edge, which
     widened the whole document by its own width on the runners' browsers. The
     search controls below take the spare room, so the actions still read as
     right-aligned. */
  justify-content: flex-start;
  gap: 10px;
  flex-wrap: wrap;
}
.work-header-search-controls {
  display: flex;
  /* Take the spare room in the actions row so the search can grow to its
     intended 210px where space permits (#1278 review). */
  flex: 1 1 auto;
  min-width: 0;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}
/* Pipeline | Board switch — same styled toggle as the Inputs page List | Board. */
.view-toggle {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
}
.view-toggle-btn,
.queue-visibility-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--txt-faint);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.view-toggle-btn:hover,
.queue-visibility-btn:hover {
  color: var(--txt);
  background: var(--nav-hover-bg);
}
.view-toggle-btn.active,
.queue-visibility-btn.active {
  color: var(--txt);
  background: var(--bg-secondary);
  box-shadow: inset 0 0 0 1px var(--border);
}
.view-toggle-btn:focus-visible,
.queue-visibility-btn:focus-visible {
  outline: 2px solid var(--accent, var(--cyan));
  outline-offset: 2px;
}
/* Reserve room at the bottom of the scrollable work queue so the pinned
   integration status bar never covers the last board rows. */
.ibar-spacer {
  height: 150px;
}
</style>

<style scoped>
/* #1137 review: phone loading/not-found shell for a ?task= link whose drawer
   has not resolved (or failed to). Matches the queue's typography and the old
   MobileTaskDetail state surface. */
.mobile-detail-state {
  display: grid;
  justify-items: start;
  gap: 9px;
  padding: 30px 0;
  color: var(--txt);
}
.mobile-detail-state h1 {
  margin: 0;
  font-size: 22px;
  line-height: 1.2;
}
.mobile-detail-state p {
  margin: 0 0 8px;
  color: var(--txt-faint);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.mobile-detail-state :deep(button) {
  min-height: 44px;
}
.work-empty-state,
.work-load-error {
  display: flex;
  align-items: center;
  gap: 16px;
  margin: 0 0 14px;
  padding: 18px 20px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--panel);
}
.work-empty-state h2,
.work-load-error h2 {
  margin: 0;
  color: var(--txt);
  font-size: 15px;
}
.work-empty-state p,
.work-load-error p {
  margin: 4px 0 0;
  color: var(--txt-muted);
  font-size: 13px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.work-empty-state > div:nth-child(2),
.work-load-error > div {
  flex: 1;
  min-width: 0;
}
.work-empty-mark {
  display: grid;
  flex: none;
  width: 38px;
  height: 38px;
  place-items: center;
  border-radius: 10px;
  background: var(--cyan-tint);
  color: var(--cyan);
  font-size: 25px;
}
.work-empty-state :deep(button),
.work-load-error :deep(button) {
  min-height: 42px;
  flex: none;
}
@media (max-width: 600px) {
  .work-empty-state,
  .work-load-error {
    align-items: flex-start;
    flex-wrap: wrap;
    gap: 12px;
    padding: 15px;
  }
  .work-empty-state > div:nth-child(2),
  .work-load-error > div {
    flex-basis: calc(100% - 50px);
  }
  .work-empty-state :deep(button),
  .work-load-error :deep(button) {
    margin-left: 50px;
  }
}
.mobile-detail-spinner {
  width: 20px;
  height: 20px;
  color: var(--cyan);
  animation: mobile-detail-spin 1s linear infinite;
}
.mobile-board-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.mobile-board-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: none;
  padding: 2px 0 8px;
}
.mobile-column-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.mobile-column-label {
  color: var(--txt);
  font-size: 19px;
  font-weight: 650;
}
.mobile-column-count {
  color: var(--txt-faint);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.mobile-board-actions {
  display: flex;
  align-items: center;
  gap: 9px;
}
.mobile-board-actions :deep(button) {
  width: 40px;
  height: 40px;
  border-radius: 50%;
}
.mobile-board-actions .mobile-add-task {
  position: fixed;
  right: 18px;
  bottom: calc(78px + var(--safe-bot));
  z-index: 60;
  width: 54px;
  height: 54px;
  box-shadow: 0 5px 16px color-mix(in srgb, var(--accent) 35%, transparent);
}
.mobile-board-actions .mobile-filter-active {
  color: var(--cyan);
  border-color: var(--cyan);
}
.mobile-column-position {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 5px;
  height: 13px;
  flex: none;
}
.mobile-column-position button {
  width: 5px;
  height: 5px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: var(--border-strong, var(--txt-faint));
  opacity: 0.45;
}
.mobile-column-position button.active {
  width: 18px;
  background: var(--cyan);
  opacity: 1;
}
.mobile-board-track {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: hidden;
  scrollbar-width: none;
  /* Keep vertical panning native. Horizontal intent is handled by pointer
     events because a nested .col-body scroller otherwise cancels the track. */
  touch-action: pan-y pinch-zoom;
}
.mobile-board-track::-webkit-scrollbar {
  display: none;
}
.mobile-board-slide {
  position: absolute;
  inset: 0;
  transition: transform 220ms ease;
  will-change: transform;
  width: 100%;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}
.mobile-board-slide[aria-hidden="true"] {
  visibility: hidden;
  pointer-events: none;
}
.mobile-parked-slide {
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  touch-action: pan-y;
}
.mobile-parked-slide::-webkit-scrollbar {
  display: none;
}
.mobile-parked-slide .mobile-parked-lists {
  margin: 0;
  max-width: none;
  min-height: 100%;
  padding-bottom: calc(104px + env(safe-area-inset-bottom));
}
.mobile-board-slide :deep(.board-col) {
  width: 100%;
  height: 100%;
  min-height: 0;
  border-radius: 12px;
}
.mobile-board-slide :deep(.col-head) {
  flex: none;
}
.mobile-board-slide :deep(.col-body) {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-bottom: calc(104px + env(safe-area-inset-bottom));
  touch-action: pan-y;
}
.mobile-work-filter-layer {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: flex-end;
}
.mobile-filter-scrim {
  position: absolute;
  inset: 0;
  border: 0;
  background: var(--overlay-bg);
}
.mobile-filter-sheet {
  position: relative;
  width: 100%;
  max-height: 86dvh;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 16px calc(20px + env(safe-area-inset-bottom));
  border-radius: 18px 18px 0 0;
  background: var(--panel-solid, var(--panel));
  box-shadow: var(--shadow-lg);
}
.mobile-filter-sheet header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.mobile-filter-sheet h2 {
  margin: 0;
  font-size: 17px;
  color: var(--txt);
}
.mobile-filter-sheet header button {
  border: 0;
  background: none;
  color: var(--txt-faint);
}
.mobile-filter-sheet :deep(.board-queue-search) {
  flex: none;
  width: 100%;
  min-width: 0;
  max-width: none;
}
.mobile-filter-sheet :deep(.filter-bar) {
  margin: 0;
}
.mobile-filter-toggles,
.mobile-quick-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 9px;
}
.mobile-filter-toggles button,
.mobile-quick-filters button {
  min-height: 36px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg);
  color: var(--txt-muted);
  font: inherit;
  font-size: 12px;
}
.mobile-quick-filters > span,
.mobile-quick-filters label {
  color: var(--txt-faint);
  font-size: 12px;
}
.mobile-quick-filters > div {
  display: flex;
  gap: 5px;
}
.mobile-quick-filters label {
  display: flex;
  align-items: center;
  gap: 6px;
}
.mobile-quick-filters :deep([data-select-trigger]) {
  min-width: 120px;
}
.mobile-parked-lists {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 9px;
  padding: 12px;
}
.mobile-parked-task {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--panel);
  color: var(--txt);
  text-align: left;
}
.mobile-parked-task span {
  color: var(--txt-faint);
}
@keyframes mobile-detail-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .mobile-detail-spinner {
    animation-duration: 2.4s;
  }
}
</style>
