// @vitest-environment jsdom
/**
 * Hub picker interaction (#1131).
 *
 * Reordering is hold-to-drag now: there is no Edit mode, so the row itself must
 * distinguish a tap (open the server) from a scroll (do nothing) from a long
 * press followed by movement (reorder). These tests drive real pointer events
 * against the component so that distinction stays honest.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import type { ServerEntry } from "../../../mobile/src/types";

const hubStyles = readFileSync(join(import.meta.dirname, "../../../mobile/src/style.css"), "utf8");

vi.mock("../../../mobile/src/haptics", () => ({
  impactLight: vi.fn(),
  impactMedium: vi.fn(),
}));

import ServerListView from "../../../mobile/src/components/ServerListView.vue";
import AddServerView from "../../../mobile/src/components/AddServerView.vue";
import TailnetDiscoveryView from "../../../mobile/src/components/TailnetDiscoveryView.vue";

const SERVERS: ServerEntry[] = [
  { id: "a", url: "https://a.example", name: "a", order: 0, createdAt: 1 },
  { id: "b", url: "https://b.example", name: "b", order: 1, createdAt: 2 },
  { id: "c", url: "https://c.example", name: "c", order: 2, createdAt: 3 },
];

function mountList(overrides: Record<string, unknown> = {}) {
  return mount(ServerListView, {
    props: {
      servers: SERVERS,
      selectedId: null,
      reachability: {},
      loaded: true,
      platform: "android",
      ...overrides,
    },
  });
}

function pointerDown(el: Element, x = 10, y = 10) {
  el.dispatchEvent(
    new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: x, clientY: y }),
  );
}

function pointerMove(x: number, y: number) {
  window.dispatchEvent(
    new MouseEvent("pointermove", { bubbles: true, cancelable: true, clientX: x, clientY: y }),
  );
}

function pointerUp() {
  window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
}

function cardIds(wrapper: ReturnType<typeof mountList>): string[] {
  return wrapper.findAll(".server-card").map((card) => card.attributes("data-server-id") ?? "");
}

describe("mobile hub server list", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (document as { elementFromPoint?: unknown }).elementFromPoint;
  });

  it("has no Edit mode and keeps only Add server at the bottom", () => {
    const wrapper = mountList();

    expect(wrapper.find('[data-testid="hub-edit-toggle"]').exists()).toBe(false);
    expect(wrapper.find(".drag-handle").exists()).toBe(false);

    expect(wrapper.find('[data-testid="hub-find-tailnet"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-testid="hub-add-server"]')).toHaveLength(1);
    expect(
      wrapper.find('[data-testid="hub-add-server"]').element.closest(".picker-actions"),
    ).not.toBeNull();
  });

  it("keeps one Add server action when the list is empty", () => {
    const wrapper = mountList({ servers: [] });

    expect(wrapper.find('[data-testid="hub-empty-state"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="hub-find-tailnet"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="hub-empty-add"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="hub-empty-find"]').text()).toContain("Find on tailnet");
  });

  it("shows distinct accessible status glyphs and keeps the rows scrollable", () => {
    const wrapper = mountList({
      reachability: { a: "reachable", b: "unreachable", c: "checking" },
    });
    const indicators = wrapper.findAll(".server-avatar");
    expect(indicators.map((avatar) => avatar.attributes("aria-label"))).toEqual([
      "Server status: Reachable",
      "Server status: Unreachable",
      "Server status: Checking…",
    ]);
    expect(
      wrapper.findAll("[data-status-icon]").map((icon) => icon.attributes("data-status-icon")),
    ).toEqual(["reachable", "unreachable", "checking"]);
    expect(wrapper.find(".reachability").exists()).toBe(false);
    const list = wrapper.find(".server-list");
    expect(list.element.tagName).toBe("UL");
    expect(list.classes()).toContain("server-list");
    expect(list.findAll(".server-row")).toHaveLength(3);
    expect(wrapper.find(".picker-actions").element.parentElement).toBe(list.element.parentElement);
    const unknown = mountList();
    expect(unknown.find(".server-avatar").attributes("aria-label")).toBe("Server status: Unknown");
    expect(unknown.find("[data-status-icon]").attributes("data-status-icon")).toBe("unknown");
  });

  it("keeps automatic tailnet discovery first and offers paste in the URL field", async () => {
    const wrapper = mount(AddServerView, {
      props: {
        mode: "add",
        name: "",
        url: "",
        busy: false,
        validating: false,
        error: "",
        canDiscover: true,
        platform: "android",
      },
    });
    expect(wrapper.find('[data-testid="hub-find-tailnet"]').exists()).toBe(true);
    expect(wrapper.find(".manual-divider").text()).toBe("or enter manually");
    expect(wrapper.find('[data-testid="hub-paste-url"]').element.parentElement).toBe(
      wrapper.find('[data-testid="hub-server-url"]').element.parentElement,
    );
    expect(wrapper.find('[data-testid="hub-save-server"]').text()).toBe("Save server");
    expect(wrapper.find(".cancel-form").text()).toBe("Cancel");
    await wrapper.find('[data-testid="hub-cancel-server"]').trigger("click");
    expect(wrapper.emitted("back")).toHaveLength(1);
    await wrapper.find('[data-testid="hub-find-tailnet"]').trigger("click");
    expect(wrapper.emitted("discover")).toHaveLength(1);
  });

  it("disables tailnet discovery when no saved server can search", async () => {
    const wrapper = mount(AddServerView, {
      props: {
        mode: "add",
        name: "",
        url: "",
        busy: false,
        validating: false,
        error: "",
        canDiscover: false,
        platform: "android",
      },
    });
    const find = wrapper.find('[data-testid="hub-find-tailnet"]');
    expect((find.element as HTMLButtonElement).disabled).toBe(true);
    expect(find.text()).toContain("Save a server first");
    await find.trigger("click");
    expect(wrapper.emitted("discover")).toBeUndefined();
  });

  it.each([
    ["empty clipboard", async () => "", "Clipboard is empty"],
    [
      "denied clipboard",
      async () => {
        throw new Error("denied");
      },
      "access is unavailable",
    ],
  ])("explains %s instead of silently ignoring paste", async (_label, readText, expected) => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText },
    });
    const wrapper = mount(AddServerView, {
      props: {
        mode: "add",
        name: "",
        url: "",
        busy: false,
        validating: false,
        error: "",
        platform: "android",
      },
    });

    await wrapper.find('[data-testid="hub-paste-url"]').trigger("click");

    expect(wrapper.find('[data-testid="hub-paste-error"]').text()).toContain(expected);
  });

  it("reports an absent Clipboard API as unavailable, not as an empty clipboard", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const wrapper = mount(AddServerView, {
      props: {
        mode: "add",
        name: "",
        url: "",
        busy: false,
        validating: false,
        error: "",
        platform: "android",
      },
    });

    await wrapper.find('[data-testid="hub-paste-url"]').trigger("click");

    const text = wrapper.find('[data-testid="hub-paste-error"]').text();
    expect(text).toContain("access is unavailable");
    expect(text).not.toContain("Clipboard is empty");
  });

  it("keeps Cancel available while editing an existing server", async () => {
    const wrapper = mount(AddServerView, {
      props: {
        mode: "edit",
        name: "dev",
        url: "https://dev.example",
        busy: false,
        validating: false,
        error: "",
        platform: "android",
      },
    });

    expect(wrapper.find('[data-testid="hub-save-server"]').text()).toBe("Done");
    expect(wrapper.find('[data-testid="hub-cancel-server"]').isVisible()).toBe(true);
    await wrapper.find('[data-testid="hub-cancel-server"]').trigger("click");
    expect(wrapper.emitted("back")).toHaveLength(1);
  });

  it("summarizes only servers with a known online or offline result", () => {
    const wrapper = mountList({
      reachability: { a: "reachable", b: "unreachable", c: "checking" },
    });
    expect(wrapper.find('[data-testid="hub-server-summary"]').text()).toContain(
      "1 online·1 offline",
    );
    expect(wrapper.findAll(".server-card")).toHaveLength(3);
    expect(wrapper.findAll(".server-host").map((host) => host.text())).toEqual(
      SERVERS.map((server) => server.url),
    );
  });

  it("opens a server on tap and edits it from the ⋮ menu", async () => {
    const wrapper = mountList();

    await wrapper.findAll(".server-row")[1].trigger("click");
    expect(wrapper.emitted("select")?.[0]).toEqual([SERVERS[1]]);

    await wrapper.findAll('[data-testid="hub-server-more"]')[2].trigger("click");
    expect(wrapper.emitted("edit")?.[0]).toEqual([SERVERS[2]]);
    // Opening the menu never also opens the server.
    expect(wrapper.emitted("select")).toHaveLength(1);
  });

  it("starts a drag only after a long press, then saves the new order on release", async () => {
    const wrapper = mountList();
    const rows = wrapper.findAll(".server-row");

    pointerDown(rows[0].element);
    vi.advanceTimersByTime(200);
    await nextTick();
    expect(wrapper.find(".server-card.dragging").exists()).toBe(false);

    vi.advanceTimersByTime(150);
    await nextTick();
    expect(wrapper.find(".server-card.dragging").attributes("data-server-id")).toBe("a");

    // The finger moves over the last card while the row is lifted.
    const last = wrapper.findAll(".server-card")[2].element;
    document.elementFromPoint = vi.fn(() => last);
    pointerMove(10, 300);
    await nextTick();

    expect(cardIds(wrapper)).toEqual(["b", "c", "a"]);

    pointerUp();
    expect(wrapper.emitted("reorder")).toEqual([["a", 2]]);

    // The click that follows a drop must not open the server.
    await wrapper.findAll(".server-row")[0].trigger("click");
    expect(wrapper.emitted("select")).toBeUndefined();

    await nextTick();
    expect(wrapper.find(".server-card.dragging").exists()).toBe(false);
    expect(cardIds(wrapper)).toEqual(["a", "b", "c"]);
  });

  it("treats movement before the hold fires as a scroll, not a drag", async () => {
    const wrapper = mountList();

    pointerDown(wrapper.findAll(".server-row")[0].element);
    pointerMove(10, 120);
    vi.advanceTimersByTime(1000);
    await nextTick();

    expect(wrapper.find(".server-card.dragging").exists()).toBe(false);
    pointerUp();
    expect(wrapper.emitted("reorder")).toBeUndefined();

    // A tap after a scroll still opens the server (the browser cancels the
    // click on a real scroll; here we assert the component did not latch).
    await wrapper.findAll(".server-row")[0].trigger("click");
    expect(wrapper.emitted("select")?.[0]).toEqual([SERVERS[0]]);
  });

  it("does not open the server when a long press is released without dragging", async () => {
    const wrapper = mountList();

    pointerDown(wrapper.findAll(".server-row")[0].element);
    vi.advanceTimersByTime(350);
    await nextTick();
    pointerUp();

    await wrapper.findAll(".server-row")[0].trigger("click");
    expect(wrapper.emitted("select")).toBeUndefined();
    expect(wrapper.emitted("reorder")).toBeUndefined();
  });

  it("refreshes from a downward pull at the top and shows the active indicator", async () => {
    const wrapper = mountList();
    const list = wrapper.find(".server-list").element;
    list.dispatchEvent(
      new TouchEvent("touchstart", {
        bubbles: true,
        touches: [{ clientY: 20 } as Touch],
      }),
    );
    const move = new TouchEvent("touchmove", {
      bubbles: true,
      cancelable: true,
      touches: [{ clientY: 100 } as Touch],
    });
    list.dispatchEvent(move);

    expect(move.defaultPrevented).toBe(true);
    expect(wrapper.emitted("refresh")).toHaveLength(1);
    const refreshing = mountList({ refreshing: true });
    expect(refreshing.find(".pull-refresh-indicator .spinning").exists()).toBe(true);
    expect(wrapper.find(".pull-refresh-indicator").classes()).not.toContain("is-visible");
  });

  it("clears pull progress on release while refresh is still running", async () => {
    const wrapper = mountList();
    const list = wrapper.find(".server-list").element;
    list.dispatchEvent(
      new TouchEvent("touchstart", {
        bubbles: true,
        touches: [{ clientY: 20 } as Touch],
      }),
    );
    list.dispatchEvent(
      new TouchEvent("touchmove", {
        bubbles: true,
        cancelable: true,
        touches: [{ clientY: 80 } as Touch],
      }),
    );
    // The parent reflects the emitted refresh asynchronously, before release.
    await wrapper.setProps({ refreshing: true } as never);
    list.dispatchEvent(new TouchEvent("touchend", { bubbles: true }));
    await nextTick();

    expect(wrapper.find(".pull-refresh-indicator").exists()).toBe(true);
    expect(wrapper.find(".pull-refresh-indicator").classes()).toContain("is-visible");
    expect(wrapper.find(".pull-refresh-spinner.spinning").exists()).toBe(true);
    await wrapper.setProps({ refreshing: false } as never);
    await nextTick();
    expect(wrapper.find(".pull-refresh-indicator").classes()).not.toContain("is-visible");
  });

  it("does not refresh from a row menu gesture", () => {
    const wrapper = mountList();
    const list = wrapper.find(".server-list").element;
    const menu = wrapper.find('[data-testid="hub-server-more"]').element;
    menu.dispatchEvent(
      new TouchEvent("touchstart", {
        bubbles: true,
        touches: [{ clientY: 20 } as Touch],
      }),
    );
    list.dispatchEvent(
      new TouchEvent("touchmove", {
        bubbles: true,
        cancelable: true,
        touches: [{ clientY: 110 } as Touch],
      }),
    );
    expect(wrapper.emitted("refresh")).toBeUndefined();
  });

  it("does not confuse an upward or scrolled-list gesture with pull-to-refresh", () => {
    const wrapper = mountList();
    const list = wrapper.find(".server-list").element;
    list.dispatchEvent(
      new TouchEvent("touchstart", {
        bubbles: true,
        touches: [{ clientY: 100 } as Touch],
      }),
    );
    list.dispatchEvent(
      new TouchEvent("touchmove", {
        bubbles: true,
        cancelable: true,
        touches: [{ clientY: 20 } as Touch],
      }),
    );
    list.dispatchEvent(new TouchEvent("touchend", { bubbles: true }));
    expect(wrapper.emitted("refresh")).toBeUndefined();

    Object.defineProperty(list, "scrollTop", { configurable: true, value: 12 });
    list.dispatchEvent(
      new TouchEvent("touchstart", {
        bubbles: true,
        touches: [{ clientY: 20 } as Touch],
      }),
    );
    list.dispatchEvent(
      new TouchEvent("touchmove", {
        bubbles: true,
        cancelable: true,
        touches: [{ clientY: 120 } as Touch],
      }),
    );
    expect(wrapper.emitted("refresh")).toBeUndefined();
  });

  it("fires once after the pull threshold and ignores gestures while refreshing", () => {
    const wrapper = mountList();
    const list = wrapper.find(".server-list").element;
    list.dispatchEvent(
      new TouchEvent("touchstart", {
        bubbles: true,
        touches: [{ clientY: 10 } as Touch],
      }),
    );
    for (const clientY of [50, 74, 130]) {
      list.dispatchEvent(
        new TouchEvent("touchmove", {
          bubbles: true,
          cancelable: true,
          touches: [{ clientY } as Touch],
        }),
      );
    }
    expect(wrapper.emitted("refresh")).toHaveLength(1);

    const refreshing = mountList({ refreshing: true });
    const busyList = refreshing.find(".server-list").element;
    busyList.dispatchEvent(
      new TouchEvent("touchstart", {
        bubbles: true,
        touches: [{ clientY: 10 } as Touch],
      }),
    );
    busyList.dispatchEvent(
      new TouchEvent("touchmove", {
        bubbles: true,
        cancelable: true,
        touches: [{ clientY: 110 } as Touch],
      }),
    );
    expect(refreshing.emitted("refresh")).toBeUndefined();
  });
});

describe("mobile tailnet discovery message", () => {
  function mountDiscovery(overrides: Record<string, unknown> = {}) {
    return mount(TailnetDiscoveryView, {
      props: {
        busy: false,
        trustedName: "bee",
        trustedUrl: "https://bee.example:7499",
        message: "",
        error: "",
        servers: [],
        selected: [],
        platform: "android",
        ...overrides,
      },
    });
  }

  it("offers manual add when the trusted server is too old for the endpoint", async () => {
    const wrapper = mountDiscovery({
      message:
        "bee is running an older RepoOS that can't list tailnet servers yet. " +
        "Update RepoOS on that machine, or add servers by URL.",
    });

    expect(wrapper.find('[data-testid="hub-discovery-message"]').text()).toContain("older RepoOS");
    const manual = wrapper.find('[data-testid="hub-discovery-add-manual"]');
    expect(manual.exists()).toBe(true);
    expect(manual.text()).toBe("Add server by URL");
    expect(wrapper.find('[data-testid="hub-add-discovered"]').exists()).toBe(false);

    await manual.trigger("click");
    expect(wrapper.emitted("manual")).toHaveLength(1);
  });

  it("does not show empty-result hints while discovery is still running", () => {
    const loading = mountDiscovery({ busy: true });
    expect(loading.text()).not.toContain("No RepoOS servers answered");

    const refreshing = mountDiscovery({
      busy: true,
      servers: [
        {
          key: "https://old.example",
          url: "https://old.example",
          name: "old",
          host: "old",
          https: true,
          saved: true,
          selectable: false,
        },
      ],
    });
    expect(refreshing.text()).not.toContain("Nothing left to add");

    const done = mountDiscovery({ busy: false });
    expect(done.text()).toContain("This server didn't find any RepoOS servers");
    expect(done.text()).toContain("Add a server by URL");
  });

  it("renders discovery results as visible list content", () => {
    const results = mountDiscovery({
      servers: [
        {
          key: "https://new.example",
          url: "https://new.example",
          name: "new",
          host: "new",
          https: true,
          saved: false,
          selectable: true,
        },
      ],
    });

    expect(results.find("template").exists()).toBe(false);
    expect(results.find(".discovery-list").isVisible()).toBe(true);
    expect(results.find('[data-testid="hub-tailnet-result"]').isVisible()).toBe(true);
  });

  it("keeps manual add reachable while discovery runs and with results", () => {
    const busy = mountDiscovery({ busy: true });
    expect(busy.find('[data-testid="hub-discovery-add-manual"]').exists()).toBe(true);
    expect(busy.find('[data-testid="hub-discovery-radar"]').exists()).toBe(true);

    const results = mountDiscovery({
      servers: [
        {
          key: "https://new.example",
          url: "https://new.example",
          name: "new",
          host: "new",
          https: true,
          saved: false,
          selectable: true,
        },
      ],
    });
    expect(results.find('[data-testid="hub-discovery-add-manual"]').exists()).toBe(true);
    expect(results.find('[data-testid="hub-add-discovered"]').exists()).toBe(true);
  });

  it("identifies the trusted server and explains the phone does not scan", () => {
    const wrapper = mountDiscovery({ busy: true });
    expect(wrapper.text()).toContain("Searching via");
    expect(wrapper.text()).toContain("bee");
    expect(wrapper.text()).toContain("https://bee.example:7499");
    expect(wrapper.text()).toContain("your phone doesn't scan or broadcast anything");
  });

  it("keeps the radar static when the system requests reduced motion", () => {
    expect(hubStyles).toMatch(
      /prefers-reduced-motion:\s*reduce[\s\S]*?\.radar-sweep\s*\{\s*animation:\s*none/,
    );
  });

  it("uses theme tokens for every redesigned surface and status color", () => {
    const selectors = [
      ".server-summary",
      ".server-summary strong",
      ".server-card",
      ".server-card.selected",
      ".server-card.dragging",
      ".server-row",
      ".more-btn",
      ".reach-dot",
      ".pull-refresh-spinner",
      ".pull-refresh-spinner .spinner-track",
      ".pull-refresh-spinner .spinner-progress",
      ".server-state-label",
      ".searching-label",
      ".searching-name",
      ".radar-visual",
      ".radar-visual::before",
      ".radar-visual::after",
      ".radar-sweep",
      ".radar-center",
      ".manual-url-link",
      ".discovery-message",
      ".discovery-failures",
      ".discovery-card",
      ".discovery-card.selected",
      ".discovery-failure-row",
      ".discovery-footnote",
      ".discovery-entry",
      ".discovery-entry-icon",
      ".discovery-entry-copy",
      ".discovery-entry-chevron",
      ".manual-divider",
      ".manual-divider::before",
      ".manual-divider::after",
      ".url-input-wrap input",
      ".paste-url",
      ".form-error",
      ".cancel-form",
      ".server-avatar.status-reachable",
      ".server-avatar.status-unreachable",
      ".server-avatar.status-checking",
      ".server-avatar.status-unknown",
    ];
    const rules = [...hubStyles.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    const matched = new Set<string>();
    const blocks = rules.flatMap(([, head, body]) => {
      const ruleSelectors = (head ?? "").split(",").map((selector) => selector.trim());
      const targets = selectors.filter((selector) => ruleSelectors.includes(selector));
      targets.forEach((selector) => matched.add(selector));
      return targets.length ? [body ?? ""] : [];
    });
    expect([...matched].sort()).toEqual([...selectors].sort());
    const declarations = blocks.join("\n");
    const colorValues = [
      ...declarations.matchAll(
        /(?:^|;)\s*(?:color|background(?:-color)?|border(?:-[a-z-]+)?|outline(?:-[a-z-]+)?|stroke|fill|box-shadow|text-shadow)\s*:\s*([^;}]+)/gim,
      ),
    ].map(([, value]) => (value ?? "").replace(/var\([^)]*\)/g, ""));
    const namedColors =
      "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(
        " ",
      );
    const literals = new RegExp(
      `(?:#[\\da-f]{3,8}\\b|\\b(?:rgb|rgba|hsl|hsla)\\s*\\(|\\b(?:${namedColors.join("|")})\\b)`,
      "i",
    );
    expect(colorValues).not.toEqual(expect.arrayContaining([expect.stringMatching(literals)]));
  });

  it("shows failed machines only inside the collapsed failure group", () => {
    const wrapper = mountDiscovery({
      servers: [
        {
          key: "unreachable:muse",
          url: "",
          name: "muse",
          host: "muse",
          https: false,
          saved: false,
          selectable: false,
          note: "Unreachable — SSH is off on muse",
        },
      ],
    });
    const group = wrapper.find('[data-testid="hub-tailnet-failures"]');
    expect(group.exists()).toBe(true);
    expect((group.element as HTMLDetailsElement).open).toBe(false);
    expect(group.text()).toContain("Couldn't check these machines (1)");
    expect(group.text()).toContain("SSH is off on muse");
    expect(wrapper.find('[data-testid="hub-tailnet-result"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Every server found is already saved");
  });
});

describe("mobile Hub touch targets", () => {
  it("keeps settings actions and the device-lock switch at the 48px target", () => {
    expect(hubStyles).toMatch(/\.settings-action\s*\{[^}]*min-height:\s*var\(--shell-touch\)/s);
    // A 32px track with 8px of extra hit area above and below is 48px to the finger.
    expect(hubStyles).toMatch(/\.switch\s*\{[^}]*height:\s*32px/s);
    expect(hubStyles).toMatch(/\.switch::before\s*\{[^}]*inset:\s*-8px 0/s);
  });
});
