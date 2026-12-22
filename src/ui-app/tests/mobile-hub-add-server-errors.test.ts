// @vitest-environment jsdom
/**
 * Hub add-server error copy and rules (QA #1242).
 *
 * Every rejected address must say what is wrong and what to do next, and an
 * unsafe scheme must never be rewritten into an https request to some host. The
 * network is always an injected fetch here; nothing contacts a real server.
 */
import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import {
  maySaveServerAfterCheck,
  serverUrlOf,
  serverUrlProblem,
  validateServer,
} from "../../../mobile/src/reachability";
import { duplicateNameProblem, duplicateUrlProblem } from "../../../mobile/src/server-entries";
import type { ServerEntry } from "../../../mobile/src/types";
import AddServerView from "../../../mobile/src/components/AddServerView.vue";
import TailnetDiscoveryView from "../../../mobile/src/components/TailnetDiscoveryView.vue";

const SAVED: ServerEntry[] = [
  { id: "a", url: "https://dev.repoos.org", name: "dev", order: 0, createdAt: 1 },
  { id: "b", url: "https://bee.tail.ts.net/alpha", name: "alpha", order: 1, createdAt: 2 },
];

describe("add-server URL problems", () => {
  it.each([
    ["", "Enter a server URL."],
    ["   ", "Enter a server URL."],
    ["http://dev.repoos.org", "uses http://, which Hub doesn't connect to"],
    ["HTTP://dev.repoos.org", "uses http://"],
    ["http:/dev.repoos.org", "uses http://"],
    ["file:///etc/passwd", "starts with file:, which Hub can't use"],
    ["javascript:alert(1)", "starts with javascript:, which Hub can't use"],
    ["ftp://dev.repoos.org", "starts with ftp:, which Hub can't use"],
    ["data:text/html,hi", "starts with data:, which Hub can't use"],
    ["https://dev.repoos.org?x=1", "Remove everything after the ? or #"],
    ["https://dev.repoos.org/#top", "Remove everything after the ? or #"],
    ["https://dev repoos", "doesn't look like a web address"],
    // WebKit and Chromium would turn these into a host `ok%20example`; refuse them here.
    ["https://ok example", "doesn't look like a web address"],
    ["https://ok%20example", "doesn't look like a web address"],
    ["https://dev.repoos.org:99999", "doesn't look like a web address"],
    ["https://user:pass@dev.repoos.org", "Remove the username and password"],
  ])("rejects %j with a plain reason", (input, reason) => {
    const problem = serverUrlProblem(input);
    expect(problem).not.toBeNull();
    expect(problem).toContain(reason);
    expect(serverUrlOf(input)).toBeNull();
  });

  it.each([
    "https://dev.repoos.org",
    "dev.repoos.org",
    "dev.repoos.org:8443",
    "https://my_server.example.com",
    "https://dev.repoos.org/",
    "https://bee.tail.ts.net/repoos/",
    "  https://dev.repoos.org  ",
  ])("accepts %j", (input) => {
    expect(serverUrlProblem(input)).toBeNull();
    expect(serverUrlOf(input)).not.toBeNull();
  });

  it("never rewrites an unsafe scheme into a request to a host", () => {
    // Before the fix, `file:///x` became `https://file/x` and was fetched.
    expect(serverUrlOf("file:///etc/passwd")).toBeNull();
    expect(serverUrlOf("ftp://dev.repoos.org")).toBeNull();
    expect(serverUrlOf("http:/dev.repoos.org")).toBeNull();
    expect(serverUrlOf("javascript:alert(1)")).toBeNull();
  });

  it("keeps the Serve path and drops the trailing slash", () => {
    expect(serverUrlOf("https://bee.tail.ts.net/repoos/")).toBe("https://bee.tail.ts.net/repoos");
  });
});

describe("add-server reachability problems", () => {
  const healthy = (body: unknown, status = 200) =>
    vi.fn(
      async () =>
        new Response(typeof body === "string" ? body : JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        }),
    );

  it("accepts a RepoOS health reply", async () => {
    await expect(
      validateServer("https://dev.repoos.org", 500, healthy({ ok: true })),
    ).resolves.toEqual({
      ok: true,
    });
  });

  it("asks the server's health path under the saved origin", async () => {
    const fetchImpl = healthy({ ok: true });
    await validateServer("https://bee.tail.ts.net/repoos/", 500, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://bee.tail.ts.net/repoos/api/health",
      expect.any(Object),
    );
  });

  it.each([
    [
      "an HTTP 404",
      healthy({ ok: true }, 404),
      "answered with HTTP 404, so it isn't a RepoOS server",
    ],
    ["an HTTP 500", healthy({ ok: true }, 500), "answered with HTTP 500"],
    [
      "a 200 sign-in page",
      healthy("<html><body>Sign in</body></html>", 200),
      "answered, but it isn't a RepoOS server",
    ],
    [
      "a 200 JSON body that is not RepoOS",
      healthy({ status: "ok" }, 200),
      "answered, but it isn't a RepoOS server",
    ],
  ])("explains %s", async (_label, fetchImpl, reason) => {
    const result = await validateServer("https://dev.repoos.org", 500, fetchImpl);
    expect(result.ok).toBe(false);
    expect(result.error).toContain(reason);
  });

  it("offers Save anyway for an unclassified WebView fetch failure (offline or certificate)", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const result = await validateServer("https://offline.example.test", 500, fetchImpl);
    expect(result).toMatchObject({
      ok: false,
      saveAnywayAvailable: true,
      error:
        "Couldn't verify that server. It may be offline, the address may be wrong, or its certificate isn't trusted by this phone. Check the address and your connection, or save it and check again later.",
    });
  });

  it("offers Save anyway for temporary 503/504 and HTTP 500, but not for a 404", async () => {
    for (const status of [502, 504]) {
      const r = await validateServer("https://offline.example.test", 500, healthy({}, status));
      expect(r).toMatchObject({ ok: false, saveAnywayAvailable: true });
      expect(r.error).toContain("temporarily unavailable");
    }
    const unavailable = await validateServer("https://offline.example.test", 500, healthy({}, 503));
    expect(unavailable).toMatchObject({ ok: false, saveAnywayAvailable: true });
    expect(unavailable.error).toContain("temporarily unavailable");

    const broken = await validateServer("https://wrong.example.test", 500, healthy({}, 500));
    expect(broken).toMatchObject({ ok: false, saveAnywayAvailable: true });
    expect(broken.error).toContain("error on its side");

    const invalid = await validateServer("https://wrong.example.test", 500, healthy({}, 404));
    expect(invalid).toMatchObject({ ok: false, saveAnywayAvailable: false });
    expect(invalid.error).toContain("isn't a RepoOS server");
  });

  it("treats certificate-like fetch messages as unclassified in WebView but still savable", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("TLS certificate is self-signed");
    });
    const result = await validateServer("https://unsafe.example.test", 500, fetchImpl);
    expect(result).toMatchObject({
      ok: false,
      saveAnywayAvailable: true,
      error:
        "Couldn't verify that server. It may be offline, the address may be wrong, or its certificate isn't trusted by this phone. Check the address and your connection, or save it and check again later.",
    });
  });

  it("says the server didn't answer in time when a slow server aborts", async () => {
    // A server that never replies; only the abort signal ends the request.
    const fetchImpl = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    );
    const result = await validateServer("https://slow.example.test", 2000, fetchImpl);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("didn't answer within 2 seconds");
    expect(result.error).toContain("Check that it's running");
    expect(result.saveAnywayAvailable).toBe(true);
  });

  it("does not contact the network for an unsafe address", async () => {
    const fetchImpl = healthy({ ok: true });
    const result = await validateServer("file:///etc/passwd", 500, fetchImpl);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("file:");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("only permits Save anyway when a failed check explicitly allows it", () => {
    expect(maySaveServerAfterCheck({ ok: true }, false)).toBe(true);
    expect(maySaveServerAfterCheck({ ok: false, saveAnywayAvailable: true }, false)).toBe(false);
    expect(maySaveServerAfterCheck({ ok: false, saveAnywayAvailable: true }, true)).toBe(true);
    expect(maySaveServerAfterCheck({ ok: false, saveAnywayAvailable: false }, true)).toBe(false);
    expect(maySaveServerAfterCheck({ ok: false }, true)).toBe(false);
  });
});

describe("duplicate servers", () => {
  it.each([
    ["https://dev.repoos.org", 'already saved as "dev"'],
    ["https://dev.repoos.org/", 'already saved as "dev"'],
    ["dev.repoos.org", 'already saved as "dev"'],
  ])("refuses the saved origin %j", (input, reason) => {
    const serverUrl = serverUrlOf(input);
    expect(serverUrl).not.toBeNull();
    expect(duplicateUrlProblem(SAVED, serverUrl as string)).toContain(reason);
  });

  it("allows a different Serve path on the same host", () => {
    expect(duplicateUrlProblem(SAVED, "https://bee.tail.ts.net/beta")).toBeNull();
    expect(duplicateUrlProblem(SAVED, "https://bee.tail.ts.net/alpha")).toContain(
      'already saved as "alpha"',
    );
  });

  it.each([
    ["dev", 'A server named "dev" is already saved.'],
    ["DEV", 'A server named "dev" is already saved.'],
    ["  Dev  ", 'A server named "dev" is already saved.'],
  ])("refuses the name %j regardless of case and spaces", (name, reason) => {
    expect(duplicateNameProblem(SAVED, name)).toContain(reason);
  });

  it("allows a new name and an empty name", () => {
    expect(duplicateNameProblem(SAVED, "staging")).toBeNull();
    expect(duplicateNameProblem(SAVED, "   ")).toBeNull();
  });

  it("lets a server keep its own name and URL when renaming", () => {
    expect(duplicateNameProblem(SAVED, "dev", "a")).toBeNull();
    expect(duplicateUrlProblem(SAVED, "https://dev.repoos.org", "a")).toBeNull();
  });
});

describe("add-server error announcement", () => {
  it("offers tailnet discovery on the Add server page", async () => {
    const wrapper = mount(AddServerView, {
      props: {
        mode: "add",
        name: "",
        url: "",
        busy: false,
        validating: false,
        error: "",
        canDiscover: true,
        platform: "web",
      },
    });
    await wrapper.find('[data-testid="hub-find-tailnet"]').trigger("click");
    expect(wrapper.emitted("discover")).toHaveLength(1);
  });

  it("offers a paste control inside the URL field and uses stacked save/cancel actions", async () => {
    const readText = vi.fn(async () => " https://paste.repoos.org ");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
    const wrapper = mount(AddServerView, {
      props: {
        mode: "add",
        name: "",
        url: "",
        busy: false,
        validating: false,
        error: "",
        platform: "web",
      },
    });
    const paste = wrapper.find('[data-testid="hub-paste-url"]');
    expect(paste.exists()).toBe(true);
    expect(paste.element.parentElement?.classList.contains("url-input-wrap")).toBe(true);
    await paste.trigger("click");
    expect(wrapper.emitted("update:url")?.[0]).toEqual(["https://paste.repoos.org"]);
    expect(wrapper.find('[data-testid="hub-save-server"]').text()).toContain("Save server");
    expect(wrapper.find(".cancel-form").text()).toBe("Cancel");
  });

  it("keeps tailnet discovery off the edit-server page", () => {
    const wrapper = mount(AddServerView, {
      props: {
        mode: "edit",
        name: "dev",
        url: "https://dev.repoos.org",
        busy: false,
        validating: false,
        error: "",
        platform: "web",
      },
    });

    expect(wrapper.find('[data-testid="hub-find-tailnet"]').exists()).toBe(false);
  });

  it("announces the inline error so a failed Save is read aloud", () => {
    const wrapper = mount(AddServerView, {
      props: {
        mode: "add",
        name: "",
        url: "http://dev.repoos.org",
        busy: false,
        validating: false,
        error: "This address uses http://, which Hub doesn't connect to.",
        platform: "web",
      },
    });
    const error = wrapper.find(".form-error");
    expect(error.attributes("role")).toBe("alert");
    expect(error.text()).toContain("uses http://");
  });
});

describe("discovery error announcement", () => {
  it("announces a failed discovery add so a screen reader reads it", () => {
    const wrapper = mount(TailnetDiscoveryView, {
      props: {
        busy: false,
        trustedName: "dev",
        trustedUrl: "https://dev.repoos.org",
        message: "",
        error: 'celleris: A server named "dev" is already saved.',
        servers: [],
        selected: [],
        platform: "web",
      },
    });
    const error = wrapper.find('[data-testid="hub-discovery-error"]');
    expect(error.attributes("role")).toBe("alert");
    expect(error.text()).toContain("already saved");
  });
});
