import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import DoneErrorCard from "../src/components/DoneErrorCard.vue";
import { fmtTime } from "../src/lib/time";

const original = {
  scrollHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight"),
  clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
};

/** jsdom does no layout, so scrollHeight/clientHeight are always 0 — stub them
 *  deterministically where layout matters. */
function stubOverflow(overflowing: boolean): void {
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get: () => (overflowing ? 60 : 10),
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => 20,
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await nextTick();
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
  for (const key of ["scrollHeight", "clientHeight"] as const) {
    const desc = original[key];
    if (desc) Object.defineProperty(HTMLElement.prototype, key, desc);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
  }
});

describe("DoneErrorCard (card mode — the compact board surface)", () => {
  it("checks for a safe kept verdict when a failure has no conflict paths", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        return { ok: true, status: 200, json: async () => ({ safe: true }) };
      }),
    );
    const wrapper = mount(DoneErrorCard, {
      props: { message: "review lock does not match branch HEAD", conflicts: [], taskId: "1103" },
    });
    await flush();
    expect(calls).toContain("/api/tasks/1103/review/keep-check");
    expect(wrapper.text()).toContain("Keep review verdict and merge");
  });

  it("skips server checks for the synthetic done-error shot task", async () => {
    window.history.replaceState({}, "", "/work?shotState=card%3AdoneError");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    mount(DoneErrorCard, {
      props: { message: "review lock does not match branch HEAD", conflicts: [], taskId: "9999" },
    });
    await flush();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("clamps the message and never expands inline", async () => {
    stubOverflow(true);
    const long = "conflict in src/components/ReallyLongComponentName.ts ".repeat(12);
    const wrapper = mount(DoneErrorCard, { props: { message: long } });

    const btn = wrapper.find("button.done-error-toggle");
    expect(btn.exists()).toBe(true);
    // Native button → keyboard operable (Enter/Space).
    expect(btn.element.tagName).toBe("BUTTON");
    // Card mode keeps the message clamped and compact — no inline detail.
    expect(wrapper.find(".done-error-msg").classes()).toContain("clamped");
    expect(wrapper.find(".done-error-detail").exists()).toBe(false);
  });

  it("emits open-panel when the collapsed error is clicked, without expanding", async () => {
    stubOverflow(true);
    const wrapper = mount(DoneErrorCard, {
      props: { message: "conflict in src/a.ts" },
      attrs: { onClick: () => {} },
    });
    await flush();

    const btn = wrapper.find("button.done-error-toggle");
    await btn.trigger("click");
    await flush();

    expect(wrapper.emitted("open-panel")).toHaveLength(1);
    // No inline expansion remains on the card.
    expect(wrapper.find(".done-error-detail").exists()).toBe(false);
    expect(wrapper.find(".done-error-msg").classes()).toContain("clamped");
  });

  it("announces the error as a live alert region", async () => {
    const wrapper = mount(DoneErrorCard, { props: { message: "boom" } });
    await flush();
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
  });

  it("renders the fix button at full width of its container", async () => {
    const wrapper = mount(DoneErrorCard, {
      props: { message: "merge conflict: src/a.ts", taskId: "0123", taskTitle: "T" },
    });
    await flush();
    const fix = wrapper.find("button.done-error-fix");
    expect(fix.exists()).toBe(true);
    expect(fix.classes()).toContain("done-error-fix");
    // Card mode: the parent styles the fix button to span the full width.
    expect(wrapper.find(".done-error--card").exists()).toBe(true);
  });

  it("routes Fix to the failing task's own debugger, not the global one (#0356)", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({
          url,
          body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
        });
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }),
    );

    const wrapper = mount(DoneErrorCard, {
      props: {
        message: "merge conflict: src/a.ts",
        step: "check",
        taskId: "0356",
        taskTitle: "Route it",
      },
    });
    await flush();

    await wrapper.find("button.done-error-fix").trigger("click");
    await flush();

    // Scoped to the task that raised the error — not the global `/api/debugger`.
    const debuggerCall = calls.find((call) => call.url === "/api/tasks/0356/debugger/message");
    expect(debuggerCall).toBeDefined();
    expect(calls.some((call) => call.url === "/api/tasks/0356/review/keep-check")).toBe(true);
    expect(String(debuggerCall?.body?.text)).toContain("0356");
    // The parent opens this task's Debug tab; the card just signals it.
    expect(wrapper.emitted("open-debugger")).toHaveLength(1);
  });
});

describe("DoneErrorCard (panel mode — the task panel)", () => {
  it("renders detail open initially, with an explicit collapse toggle", async () => {
    const wrapper = mount(DoneErrorCard, {
      props: {
        mode: "panel",
        message: "merge conflict: src/a.ts, src/b.ts",
        step: "check",
        conflicts: ["src/a.ts", "src/b.ts"],
        hint: "Fix the failure in the feature branch's worktree, commit, and retry the close-out.",
        detail: "deletion detected by watcher\n  at tests/x.test.ts:12",
      },
    });
    await flush();

    // Message is not clamped — the full error is shown.
    expect(wrapper.find(".done-error-toggle").exists()).toBe(false);
    expect(wrapper.find(".done-error-msg").classes()).not.toContain("clamped");
    expect(wrapper.find(".done-error-detail").exists()).toBe(true);
    expect(wrapper.text()).toContain("Move to done failed");
    expect(wrapper.text()).toContain("at check");
    expect(wrapper.text()).toContain("Check output");
    expect(wrapper.text()).toContain("tests/x.test.ts:12");
    expect(wrapper.text()).toContain("Conflicting files");
    expect(wrapper.text()).toContain("src/a.ts");
    expect(wrapper.text()).toContain("Fix the failure in the feature branch's worktree");
    expect(wrapper.find(".done-error--panel").exists()).toBe(true);
    expect(wrapper.find(".done-error-output-toggle").attributes("aria-expanded")).toBe("true");
  });

  it("renders full detail without needing any interaction (0272)", async () => {
    const wrapper = mount(DoneErrorCard, {
      props: { mode: "panel", message: "boom", detail: "long stack trace\nline2" },
    });
    await flush();
    expect(wrapper.find(".done-error-detail").exists()).toBe(true);
    expect(wrapper.text()).toContain("long stack trace");
  });

  it("collapses raw output after handing the failure to the Debugger", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })),
    );
    const wrapper = mount(DoneErrorCard, {
      props: { mode: "panel", message: "boom", detail: "long stack trace", taskId: "0459" },
    });
    await flush();
    expect(wrapper.find(".done-error-pre").exists()).toBe(true);

    await wrapper.find(".done-error-fix").trigger("click");
    await flush();

    expect(wrapper.find(".done-error-pre").exists()).toBe(false);
    expect(wrapper.find(".done-error-output-toggle").attributes("aria-expanded")).toBe("false");
    expect(wrapper.emitted("open-debugger")).toHaveLength(1);
  });

  it("signals that Support should be opened from the task drawer", async () => {
    const wrapper = mount(DoneErrorCard, { props: { mode: "panel", message: "boom" } });
    await wrapper.find(".done-error-support").trigger("click");
    expect(wrapper.emitted("open-support")).toHaveLength(1);
  });

  it("keeps canned failure guidance in an accessible help popover", async () => {
    const wrapper = mount(DoneErrorCard, {
      props: { mode: "panel", message: "boom", hint: "Retry after resolving the conflict." },
    });
    const summary = wrapper.find(
      '.done-error-help summary[aria-label="Help for this close-out failure"]',
    );
    expect(summary.exists()).toBe(true);
    expect(summary.element.tagName).toBe("SUMMARY");
    expect(wrapper.find(".done-error-help-popover").text()).toContain(
      "Retry after resolving the conflict.",
    );
    await wrapper.find(".done-error-help-popover button").trigger("click");
    expect(wrapper.emitted("open-status-details")).toHaveLength(1);
  });

  it("shows a local clock time in the panel headline when failedAt is set", async () => {
    const failedAt = "2026-09-23T04:32:00.000Z";
    const wrapper = mount(DoneErrorCard, {
      props: { mode: "panel", message: "boom", step: "check", failedAt },
    });
    await flush();
    const head = wrapper.find(".done-error-head");
    expect(head.text()).toContain(`at check · ${fmtTime(failedAt)}`);
    expect(head.attributes("title")).toBe(new Date(failedAt).toLocaleString());
  });

  it("omits the clock time from the panel headline when failedAt is absent", async () => {
    const wrapper = mount(DoneErrorCard, {
      props: { mode: "panel", message: "boom", step: "check" },
    });
    await flush();
    const head = wrapper.find(".done-error-head");
    expect(head.text()).toBe("Move to done failed at check");
    expect(head.attributes("title")).toBeUndefined();
  });
});

describe("DoneErrorCard (auto-repair in flight — #0385)", () => {
  const retryHint = {
    label: "fixing check failure (retry 1/2)",
    title: "`repoos check` failed right after handoff — the engineer is automatically fixing it",
    cls: "tc-coding",
  };

  it("shows the being-resolved framing instead of a bare dead-end error", async () => {
    const wrapper = mount(DoneErrorCard, {
      props: { mode: "panel", message: "The validation check failed", retryHint },
    });
    await flush();

    const banner = wrapper.find(".done-error-retry");
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain("fixing check failure (retry 1/2)");
    expect(banner.text()).toContain("automatically fixing it");
  });

  it("relabels Fix so it reads as additional, not the only path", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }),
    );
    const wrapper = mount(DoneErrorCard, {
      props: {
        message: "The validation check failed",
        taskId: "0385",
        taskTitle: "T",
        retryHint,
      },
    });
    await flush();

    const fix = wrapper.find("button.done-error-fix");
    expect(fix.text()).toBe("Investigate anyway");
    expect(fix.attributes("title")).toMatch(/already repairing this automatically/i);
    // Card mode leaves the framing to TaskCard's own `.tc-hint` chip — the
    // banner is the drawer's (panel) surface.
    expect(wrapper.find(".done-error-retry").exists()).toBe(false);

    // It still routes to the task's own debugger — it just doesn't pretend
    // to be the only recovery path.
    await fix.trigger("click");
    await flush();
    expect(calls).toEqual([
      "/api/tasks/0385/review/keep-check",
      "/api/tasks/0385/debugger/message",
    ]);
    expect(wrapper.emitted("open-debugger")).toHaveLength(1);
  });

  it("keeps the plain dead-end Fix button when no retry is in flight", async () => {
    const wrapper = mount(DoneErrorCard, {
      props: { message: "boom", taskId: "0385", retryHint: null },
    });
    await flush();

    expect(wrapper.find(".done-error-retry").exists()).toBe(false);
    const fix = wrapper.find("button.done-error-fix");
    expect(fix.text()).toBe("Fix");
    expect(fix.attributes("title")).toBeUndefined();
  });
});

describe("DoneErrorCard (panel mode — collapse and copy)", () => {
  it("shows the Debugger tl;dr only in the collapsed one-line headline (#0595)", async () => {
    const wrapper = mount(DoneErrorCard, {
      props: {
        mode: "panel",
        message: "The validation check failed — long raw headline",
        tldr: "Vitest failed on foo.test.ts — fix it in the worktree and retry.",
      },
    });
    await flush();
    expect(wrapper.find(".done-error-msg").text()).toContain("long raw headline");
    expect(wrapper.find(".debug-tldr-sentence").text()).toContain("Vitest failed on foo.test.ts");

    await wrapper.find('button[aria-label="Collapse error"]').trigger("click");
    await flush();
    expect(wrapper.find(".done-error-msg").text()).toContain("Vitest failed on foo.test.ts");
    expect(wrapper.find(".done-error-msg").text()).not.toContain("long raw headline");
    expect(wrapper.find(".done-error-tldr").exists()).toBe(false);
  });

  const props = {
    mode: "panel" as const,
    message: "check failed",
    step: "check",
    detail: "FAIL tests/a.test.ts:1\nboom",
    taskId: "0589",
    taskTitle: "Some task",
  };

  it("folds the whole card to a single headline line and back", async () => {
    const wrapper = mount(DoneErrorCard, { props });
    expect(wrapper.find(".done-error-detail").exists()).toBe(true);
    expect(wrapper.find(".done-error-fix").exists()).toBe(true);

    await wrapper.find('button[aria-label="Collapse error"]').trigger("click");
    expect(wrapper.find(".done-error-detail").exists()).toBe(false);
    expect(wrapper.find(".done-error-fix").exists()).toBe(false);
    expect(wrapper.find(".done-error-msg").classes()).toContain("oneline");

    await wrapper.find('button[aria-label="Expand error"]').trigger("click");
    expect(wrapper.find(".done-error-detail").exists()).toBe(true);
  });

  it("copies the headline, phase and full output in one click", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const wrapper = mount(DoneErrorCard, { props });

    await wrapper.find('button[aria-label="Copy error"]').trigger("click");
    await flush();

    const text = writeText.mock.calls[0][0] as string;
    expect(text).toContain("task #0589");
    expect(text).toContain("Phase: check");
    expect(text).toContain("FAIL tests/a.test.ts:1\nboom");
    expect(wrapper.find('button[aria-label="Copied"]').exists()).toBe(true);
  });
});

describe("close-out retry", () => {
  for (const mode of ["card", "panel"] as const) {
    it(`offers retry beside Fix in ${mode} mode only when eligible`, async () => {
      const wrapper = mount(DoneErrorCard, {
        props: {
          mode,
          message: "failed",
          taskId: "42",
          canRetry: true,
          mainChangedSinceFailure: true,
        },
      });
      expect(wrapper.text()).toContain(
        "Fix sends an engineer to change the branch; Retry re-runs the gate.",
      );
      expect(wrapper.text()).toContain("main changed since this failed");
      expect(wrapper.text()).toContain("Fix");
      const retry = wrapper
        .findAll("button")
        .find((button) => button.text() === "Retry Move to done");
      expect(retry).toBeDefined();
      await retry!.trigger("click");
      expect(wrapper.emitted("retry")).toHaveLength(1);
      wrapper.unmount();
      const blocked = mount(DoneErrorCard, {
        props: {
          mode,
          message: "failed",
          taskId: "42",
          canRetry: false,
          mainChangedSinceFailure: false,
        },
      });
      expect(blocked.text()).not.toContain("Retry Move to done");
      expect(blocked.text()).not.toContain("main changed since this failed");
      blocked.unmount();
    });
  }
});
