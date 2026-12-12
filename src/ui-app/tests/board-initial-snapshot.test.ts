import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import BoardColumn from "../src/components/BoardColumn.vue";
import { useRepoStore } from "../src/stores/repo";

it("does not collapse populated columns while a newer initial board fetch is pending", async () => {
  localStorage.removeItem("repoos.board.collapsed");
  const pinia = createPinia();
  setActivePinia(pinia);
  const repo = useRepoStore();
  let resolveOlder!: (value: Response) => void;
  let resolveLatest!: (value: Response) => void;
  const older = new Promise<Response>((resolve) => {
    resolveOlder = resolve;
  });
  const latest = new Promise<Response>((resolve) => {
    resolveLatest = resolve;
  });
  const fetchMock = vi.fn().mockReturnValueOnce(older).mockReturnValueOnce(latest);
  vi.stubGlobal("fetch", fetchMock);
  const response = (tasks: object[]) =>
    new Response(
      JSON.stringify({
        tasks,
        counts: { draft: 0, inbox: 0, ready: tasks.length, active: 0, review: 0, done: 0 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const first = repo.refresh();
  const second = repo.refresh();
  resolveOlder(response([]));
  await first;
  repo.loading = false;
  const wrapper = mount(BoardColumn, {
    props: { col: { id: "ready", label: "Ready", color: "#000" } },
    global: {
      plugins: [pinia],
      stubs: { TaskCard: true, RestartTaskDialog: true, ReviewConfirmDialog: true, Teleport: true },
    },
  });
  try {
    expect(repo.boardLoaded).toBe(false);
    expect(localStorage.getItem("repoos.board.collapsed")).toBeNull();
    resolveLatest(
      response([
        {
          id: "1",
          title: "Waiting",
          status: "ready",
          assignee: "ai",
          isArchived: false,
          isHeld: false,
        },
      ]),
    );
    await second;
    await nextTick();
    expect(repo.boardLoaded).toBe(true);
    expect(JSON.parse(localStorage.getItem("repoos.board.collapsed") ?? "[]")).not.toContain(
      "ready",
    );
    expect(wrapper.get(".col-head").attributes("aria-expanded")).toBe("true");
  } finally {
    wrapper.unmount();
    vi.unstubAllGlobals();
    localStorage.removeItem("repoos.board.collapsed");
  }
});
