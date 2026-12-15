import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, rmdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RouteContext } from "../../server/routes/types.js";
import {
  getReleaseEmail,
  getReleaseEmailPreview,
  sendReleaseEmailNow,
} from "../../server/routes/release.js";
import type { RepoOSConfig } from "../../core/types.js";
import { loadConfig, parseReleaseEmailConfig } from "../../core/config.js";
import {
  deliverCutReleaseEmail,
  resumePendingReleaseEmails,
  activeReleaseEmailCount,
  createReleaseUnsubscribeUrl,
  escapeHtml,
  getReleaseEmailRecord,
  isPrereleaseVersion,
  markdownToHtml,
  previewReleaseEmail,
  readReleaseEmailLog,
  renderReleaseEmail,
  summarizeReleaseNotes,
  resendReleaseEmail,
  startCutReleaseEmail,
  waitForPublishedRelease,
  unsubscribeReleaseEmail,
  type ReleaseEmailDeps,
} from "../../server/release-email.js";
import { readReleaseHistory, type ReleaseHistoryEntry } from "../../server/release-history.js";
import { wireAttentionNotifications } from "../../server/attention-notify.js";
import type { AttentionEventStore } from "../../server/attention-events.js";
import type { RecordedAttentionEvent } from "../../core/attention.js";
import { cmdRelease } from "../../commands/release.js";
import { RepoOsApi, RepoOsApiError } from "../../cli/repoos-api.js";

// Fake values only: no real key, no real address, and no network. Every test
// passes its own fetch so nothing reaches Resend or GitHub.
const FAKE_KEY = "re_test_fake_key";
const FAKE_FROM = "releases@example.test";
const RECIPIENTS = ["team-a@example.test", "team-b@example.test"];

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "release-email-"));
  mkdirSync(join(root, ".repoos"), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function entry(overrides: Partial<ReleaseHistoryEntry> = {}): ReleaseHistoryEntry {
  return {
    version: "0.6.0",
    tag: "v0.6.0",
    date: "2026-11-10",
    notes: "### Features\n\n- Faster boot\n- New **release** page",
    ...overrides,
  };
}

function writeHistory(entries: ReleaseHistoryEntry[]): void {
  writeFileSync(join(root, "release-history.json"), JSON.stringify({ releases: entries }), "utf8");
}

function makeConfig(
  email: Partial<NonNullable<RepoOSConfig["release"]>["email"]> = {},
  options: { repository?: string; provider?: boolean } = {},
): RepoOSConfig {
  const provider =
    options.provider === false
      ? undefined
      : {
          type: "resend" as const,
          apiKey: FAKE_KEY,
          fromAddress: FAKE_FROM,
          fromName: "RepoOS",
        };
  return {
    root,
    cacheDir: ".repoos",
    release: {
      enabled: true,
      name: "RepoOS",
      ...(options.repository ? { repository: options.repository } : {}),
      email: { enabled: true, to: RECIPIENTS, when: "tagged", ...email },
    },
    auth: { enabled: false, ...(provider ? { emailProvider: provider } : {}) },
  } as unknown as RepoOSConfig;
}

/** A fetch double: Resend accepts every send unless `failFor` says otherwise. */
function fakeFetch(
  options: {
    github?: (call: number) => Response | Promise<Response>;
    resendFailFor?: string;
  } = {},
) {
  const resendTo: string[] = [];
  const githubUrls: string[] = [];
  let githubCalls = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://api.resend.com/emails") {
      const body = JSON.parse(String(init?.body)) as { to: string[] };
      const to = body.to[0]!;
      if (to === options.resendFailFor) {
        return new Response("rejected", { status: 422 });
      }
      resendTo.push(to);
      return new Response("{}", { status: 200 });
    }
    githubUrls.push(url);
    githubCalls++;
    if (options.github) return options.github(githubCalls);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, resendTo, githubUrls, githubCalls: () => githubCalls };
}

/** Sleep that resolves at once and records the requested delays. */
function instantSleep() {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => void waits.push(ms) };
}

function publishedResponse(): Response {
  return new Response(JSON.stringify({ draft: false, assets: [{ name: "repoos.tgz" }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("deliverCutReleaseEmail Resend wiring", () => {
  it("posts one correctly addressed Resend message per recipient to a local endpoint", async () => {
    const requests: Array<{
      headers: Record<string, string | string[] | undefined>;
      body: unknown;
    }> = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        requests.push({
          headers: req.headers,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"id":"local-test"}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const localUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/emails`;
    const config = makeConfig();
    const fetchLocalResend = ((input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.resend.com/emails");
      return fetch(localUrl, init);
    }) as typeof fetch;

    try {
      const record = await deliverCutReleaseEmail(
        config,
        entry(),
        {},
        { fetchImpl: fetchLocalResend },
      );

      expect(record?.status).toBe("sent");
      expect(record?.sentTo).toEqual(RECIPIENTS);
      expect(requests).toHaveLength(RECIPIENTS.length);
      expect(requests.map(({ headers }) => headers.authorization)).toEqual(
        RECIPIENTS.map(() => `Bearer ${FAKE_KEY}`),
      );
      expect(requests.map(({ body }) => body)).toEqual(
        RECIPIENTS.map((to) => ({
          from: `RepoOS <${FAKE_FROM}>`,
          to: [to],
          subject: "RepoOS v0.6.0 released — Faster boot",
          html: expect.any(String),
          text: expect.any(String),
        })),
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});

describe("isPrereleaseVersion", () => {
  it("flags beta, canary and rc tags and passes stable versions", () => {
    expect(isPrereleaseVersion("0.6.0-beta.1")).toBe(true);
    expect(isPrereleaseVersion("0.6.0-canary.3")).toBe(true);
    expect(isPrereleaseVersion("0.6.0-rc.2")).toBe(true);
    expect(isPrereleaseVersion("0.6.0")).toBe(false);
  });
});

describe("renderReleaseEmail", () => {
  it("uses the project and version in the subject", () => {
    const out = renderReleaseEmail(makeConfig(), entry());
    expect(out.subject).toBe("RepoOS v0.6.0 released — Faster boot");
    expect(out.html).toContain("RepoOS v0.6.0 is here");
    expect(out.html.indexOf("TL;DR")).toBeLessThan(out.html.indexOf("Highlights"));
    expect(out.text).not.toContain("FULL RELEASE NOTES");
    expect(out.html).not.toContain("Full release notes</h2>");
  });

  it("uses headings and actual notes to make a short release summary", () => {
    const out = renderReleaseEmail(
      makeConfig(),
      entry({
        notes:
          "### Task drawer: compact metadata\n\nThe drawer starts with a compact summary. Click to open full controls.\n\n### Other\n\nUpdated small labels.",
      }),
    );
    expect(out.subject).toBe("RepoOS v0.6.0 released — Task drawer: compact metadata");
    const highlights = out.html.match(/<h2[^>]*>Highlights<\/h2><ul>(.*?)<\/ul>/s)?.[1] ?? "";
    expect(highlights).toContain(
      "<strong>Task drawer: compact metadata</strong> — The drawer starts with a compact summary.",
    );
    expect(highlights).not.toContain("Click to open full controls");
    expect(highlights).not.toContain("Dependency chips");
    expect(
      summarizeReleaseNotes("### Task drawer\n\nFirst sentence. Second sentence."),
    ).toMatchObject({ highlights: [{ name: "Task drawer", detail: "First sentence." }] });
    for (const [notes, name, detail] of [
      ["## Fixes\n- Fix boot. Also improves recovery.", "Fix boot", "Fix boot."],
      [
        "## Improvements\n- Improve telemetry. Adds traces. Keeps metrics.",
        "Improve telemetry",
        "Improve telemetry.",
      ],
      ["## Features\n- New release page", "New release page", "New release page"],
    ]) {
      expect(summarizeReleaseNotes(notes!)).toMatchObject({
        highlights: [{ name, detail }],
      });
    }
    expect(out.html).not.toContain("<h3");
    const loneOther = renderReleaseEmail(
      makeConfig(),
      entry({ notes: "### Other\n\n- Updated small labels." }),
    );
    expect(loneOther.html).not.toContain("Other</h3>");
  });

  it("keeps the checked-in sample emails on the current layout (no Full release notes section)", () => {
    const dir = join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "..",
      "docs",
      "release-email-samples",
    );
    for (const file of ["v0.5.103.html", "v0.5.103.txt"]) {
      const body = readFileSync(join(dir, file), "utf8");
      expect(body).not.toMatch(/Full release notes<\/h2>|^FULL RELEASE NOTES$/m);
      expect(body).toMatch(/Highlights<\/h2>|^HIGHLIGHTS$/m);
    }
  });

  it.each(["101", "102", "103"])(
    "summarizes the actual 0.5.%s notes without commit noise or cut words",
    (suffix) => {
      const version = `0.5.${suffix}`;
      const notes = readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), "fixtures", "release-email", `${version}.md`),
        "utf8",
      );
      const summary = summarizeReleaseNotes(notes);
      const out = renderReleaseEmail(
        makeConfig({}, { repository: "repo-os/repoos" }),
        entry({ version, tag: `v${version}`, notes }),
      );
      expect(summary.highlights.length).toBeGreaterThan(0);
      const htmlHighlights = out.html.split(">Highlights</h2><ul>")[1]!.split("</ul>")[0]!;
      const textHighlights = out.text.split("HIGHLIGHTS\n")[1]!.split("\n\nKNOWN ISSUES")[0]!;
      for (const { name, detail } of summary.highlights) {
        if (detail.toLowerCase().startsWith(name.replace(/…$/, "").toLowerCase())) {
          expect(htmlHighlights).toContain(`<li style="margin:8px 0">${escapeHtml(detail)}</li>`);
          expect(textHighlights).toContain(`- ${detail}\n`);
        }
      }
      for (const { name, detail } of summary.highlights) {
        expect(name).not.toMatch(/^(?:merge|wip)/i);
        if (detail.toLowerCase().startsWith(name.toLowerCase()) && detail.length > name.length) {
          expect(detail[name.length]).toMatch(/[\s.!?:,]/);
        }
        if (name.endsWith("…")) expect(detail.startsWith(name.slice(0, -1) + " ")).toBe(true);
      }
      expect(out.subject).not.toMatch(/(?:merge branch|WIP:)/i);
      expect(summary.tldr).not.toMatch(/(?:merge branch|WIP:)/i);
      if (suffix === "102") {
        expect(summary.highlights.every(({ detail }) => /^(?:fix|feat)\(/i.test(detail))).toBe(
          true,
        );
        expect(out.text).not.toContain("checkpoint");
      }
      expect(summary.tldr).not.toContain("…:");
      const tldr = out.text.split("TL;DR\n")[1]?.split("\n")[0] ?? "";
      expect(tldr).not.toContain(summary.highlights[0]!.detail);
      if (suffix === "103") {
        expect(summary.highlights).toHaveLength(5);
        expect(out.html).toContain(
          '1 more user-facing change in the full release notes on <a href="https://github.com/repo-os/repoos/releases/tag/v0.5.103">Release on GitHub</a>',
        );
        expect(out.text).toContain(
          "1 more user-facing change in the full release notes on Release on GitHub: https://github.com/repo-os/repoos/releases/tag/v0.5.103",
        );
      }
    },
  );

  it.each([
    "Shared Android emulators left orphaned can be reclaimed.",
    "Docs brought up to date.",
    "fix(1352): needs-input alerts carry blocking questions",
    "An especially long improvement that fixes a recurring problem for everyone using the application.",
  ])("renders an unlabelled highlight once: %s", (note) => {
    const out = renderReleaseEmail(makeConfig(), entry({ notes: `- ${note}` }));
    const detail = summarizeReleaseNotes(`- ${note}`).highlights[0]!.detail;
    const html = out.html.split(">Highlights</h2><ul>")[1]!.split("</ul>")[0]!;
    const text = out.text.split("HIGHLIGHTS\n")[1]!.split("\n\nKNOWN ISSUES")[0]!.trim();
    expect(html).toBe(`<li style="margin:8px 0">${escapeHtml(detail)}</li>`);
    expect(text).toBe(`- ${detail}`);
  });

  it("keeps a user-facing note whose title is one overlong token", () => {
    const token = "x".repeat(80);
    const summary = summarizeReleaseNotes(`- ${token}`);
    expect(summary.highlights).toHaveLength(1);
    expect(summary.tldr).not.toBe("No user-facing changes in this release.");
    expect(summary.highlights[0]!.name.endsWith("…")).toBe(true);
  });

  it("ranks breaking conventional commits and strips their prefix", () => {
    const summary = summarizeReleaseNotes(
      "- docs: tidy\n- feat!: drop the legacy flag\n- fix(api)!: reject empty ids",
    );
    expect(summary.highlights[0]!.detail).toMatch(/^(?:feat!|fix\(api\)!):/);
    const out = renderReleaseEmail(makeConfig(), entry({ notes: "- feat!: drop the legacy flag" }));
    expect(out.subject).toBe("RepoOS v0.6.0 released — drop the legacy flag");
  });

  it("handles internal-only changes and bounded subjects", () => {
    const internal = summarizeReleaseNotes(
      "- Merge branch 'main'\n- WIP: engineer self-check checkpoint (#1)",
    );
    expect(internal.highlights).toEqual([]);
    expect(internal.tldr).toBe("No user-facing changes in this release.");
    const out = renderReleaseEmail(
      makeConfig(),
      entry({
        notes:
          "- A long improvement that explains how the release fixes a recurring problem for everyone using it.",
      }),
    );
    expect(out.subject).toBe("RepoOS v0.6.0 released");
    const lead = renderReleaseEmail(
      makeConfig(),
      entry({
        notes:
          "- Server stability: a slow git command no longer shuts down the RepoOS server for everyone.",
      }),
    );
    expect(lead.subject).toBe("RepoOS v0.6.0 released — Server stability");
    const prefixed = renderReleaseEmail(
      makeConfig(),
      entry({ notes: "- fix(1352): needs-input alerts carry blocking questions" }),
    );
    expect(prefixed.subject).toBe(
      "RepoOS v0.6.0 released — needs-input alerts carry blocking questions",
    );
    expect(
      summarizeReleaseNotes(
        "- A long improvement that explains how the release fixes a recurring problem for everyone using it.",
      ).tldr,
    ).not.toContain("…:");
  });

  it.each([0, 1, 2])("omits a headline when its subject budget is %i", (budget) => {
    const config = makeConfig();
    config.release!.name = "P".repeat(78 - " v0.6.0 released".length - 3 - budget);
    const out = renderReleaseEmail(config, entry({ notes: "- Useful improvement" }));
    expect(out.subject).toBe(`${config.release!.name} v0.6.0 released`);
  });

  it("does not repeat full notes after Highlights", () => {
    const notes =
      "## Fixes\n- First fix\n## Features\n- New feature\n## Fixes\n- Second fix\n- First fix";
    const out = renderReleaseEmail(makeConfig(), entry({ notes }));
    expect(out.text).not.toContain("FULL RELEASE NOTES");
    expect(out.html).not.toContain("Full release notes</h2>");
    const textHighlights = out.text.split("HIGHLIGHTS\n")[1]!.split("\n\nKNOWN ISSUES")[0]!;
    expect(textHighlights.match(/First fix/g)).toHaveLength(1);
    expect(out.html.match(/First fix/g)).toHaveLength(1);
  });

  it("omits the headline when notes cannot produce one", () => {
    const out = renderReleaseEmail(makeConfig(), entry({ notes: "" }));
    expect(out.subject).toBe("RepoOS v0.6.0 released");
  });

  it("escapes release notes and known issues so they cannot inject markup", () => {
    const out = renderReleaseEmail(
      makeConfig(),
      entry({
        notes: '<script>alert(1)</script> & "quotes"',
        knownIssues: "<img src=x onerror=alert(1)>",
      }),
    );
    expect(out.html).not.toContain("<script>");
    expect(out.html).not.toContain("<img");
    expect(out.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("only links http and https targets from notes", () => {
    const html = markdownToHtml("[docs](https://example.test/a) and [bad](javascript:alert(1))");
    expect(html).toContain('<a href="https://example.test/a">docs</a>');
    expect(html).not.toContain('href="javascript:');
  });

  it("says so when the release has no notes", () => {
    const out = renderReleaseEmail(makeConfig(), entry({ notes: "   " }));
    expect(out.html).toContain("No release notes were written for this release.");
    expect(out.text).toContain("No release notes were written for this release.");
  });

  it("renders 'None recorded' when there are no known issues", () => {
    const out = renderReleaseEmail(makeConfig(), entry({ knownIssues: "  " }));
    expect(out.html).toContain("None recorded.");
    expect(out.text).toContain("None recorded.");
  });

  it("renders known issues when the operator recorded them", () => {
    const out = renderReleaseEmail(
      makeConfig(),
      entry({ knownIssues: "- Tray icon flickers on macOS 27" }),
    );
    expect(out.html).toContain("Tray icon flickers on macOS 27");
    expect(out.html).not.toContain("None recorded.");
  });

  it("summarizes additional changes without repeating the full notes", () => {
    const long = Array.from({ length: 400 }, (_, i) => `- change ${i}`).join("\n");
    const out = renderReleaseEmail(
      makeConfig({}, { repository: "repo-os/repoos" }),
      entry({ notes: long }),
    );
    expect(out.html).toContain("395 more user-facing changes");
    expect(out.html).toContain(
      'on <a href="https://github.com/repo-os/repoos/releases/tag/v0.6.0">Release on GitHub</a>',
    );
    expect(out.text).toContain("395 more user-facing changes in the full release notes");
    expect(out.text).toContain("This release includes 400 user-facing changes.");
    expect(out.html).not.toContain("change 399");
    expect(out.text).not.toContain("- change 399");
  });

  it("adds GitHub and changelog links only when a repository is configured", () => {
    const without = renderReleaseEmail(makeConfig(), entry());
    expect(without.html).not.toContain("github.com");
    const withRepo = renderReleaseEmail(makeConfig({}, { repository: "repo-os/repoos" }), entry());
    expect(withRepo.html).toContain("https://github.com/repo-os/repoos/releases/tag/v0.6.0");
    expect(withRepo.html).toContain("https://github.com/repo-os/repoos/blob/v0.6.0/CHANGELOG.md");
    expect(withRepo.text).toContain("Release on GitHub: https://github.com/repo-os/repoos");
  });

  it("does not render full note sections in the email", () => {
    const out = renderReleaseEmail(
      makeConfig({}, { repository: "repo-os/repoos" }),
      entry({
        notes:
          "## Features\n- New dashboard\n## Fixes\n- Corrected export\n## Other\n- Updated docs\n- Faster boot\n- Better recovery\n- Improved reports",
      }),
    );
    expect(out.html).not.toContain("<h3");
    expect(out.html).toContain("New dashboard");
    expect(out.html).not.toContain("Improved reports");
    expect(out.html).toContain("1 more user-facing change");
    expect(out.html).toContain("https://github.com/repo-os/repoos/releases/tag/v0.6.0");
    expect(out.text).toContain("1 more user-facing change in the full release notes");
  });

  it("builds release and changelog links for a non-GitHub repository URL", () => {
    const out = renderReleaseEmail(
      makeConfig({}, { repository: "https://codeberg.org/team/project" }),
      entry(),
    );
    expect(out.html).toContain("https://codeberg.org/team/project/-/releases/tag/v0.6.0");
    expect(out.html).toContain("https://codeberg.org/team/project/-/blob/v0.6.0/CHANGELOG.md");
  });

  it("creates a recipient-specific unsubscribe token and suppresses that recipient", () => {
    const url = createReleaseUnsubscribeUrl(
      makeConfig(),
      "team-a@example.test",
      "https://app.example.test",
    );
    expect(url).toMatch(
      /^https:\/\/app\.example\.test\/api\/release\/email\/unsubscribe\?token=[a-f0-9]+$/,
    );
    const token = new URL(url).searchParams.get("token")!;
    expect(unsubscribeReleaseEmail(makeConfig(), token)).toBe(true);
    expect(unsubscribeReleaseEmail(makeConfig(), token)).toBe(false);
  });

  it("shows the upgrade command only when one is supplied", () => {
    const plain = renderReleaseEmail(makeConfig(), entry());
    expect(plain.html).not.toContain("To upgrade");
    const upgrade = renderReleaseEmail(makeConfig(), entry(), { upgradeCommand: "repoos upgrade" });
    expect(upgrade.html).toContain("<code>repoos upgrade</code>");
    expect(upgrade.text).toContain("To upgrade: repoos upgrade");
  });

  it("marks a prerelease in the body", () => {
    const out = renderReleaseEmail(
      makeConfig(),
      entry({ version: "0.6.0-rc.1", tag: "v0.6.0-rc.1" }),
    );
    expect(out.html).toContain("prerelease");
    expect(out.text).toContain("(prerelease)");
  });

  it("escapes the HTML helper on its own", () => {
    expect(escapeHtml(`a&b<c>"d"'e'`)).toBe("a&amp;b&lt;c&gt;&quot;d&quot;&#39;e&#39;");
  });
});

describe("parseReleaseEmailConfig", () => {
  it("returns undefined when no release.email key is set", () => {
    expect(parseReleaseEmailConfig({})).toBeUndefined();
  });

  it("keeps valid addresses, drops invalid ones, and dedupes", () => {
    const email = parseReleaseEmailConfig({
      "release.email.enabled": true,
      "release.email.to": ["hello@repoos.org", "not-an-address", "hello@repoos.org", " "],
      "release.email.when": "tagged",
      "release.email.includePrereleases": true,
    });
    expect(email).toEqual({
      enabled: true,
      to: ["hello@repoos.org"],
      when: "tagged",
      includePrereleases: true,
    });
  });

  it("accepts a comma-separated recipient string", () => {
    const email = parseReleaseEmailConfig({
      "release.email.to": "a@example.test, b@example.test",
    });
    expect(email?.to).toEqual(["a@example.test", "b@example.test"]);
  });

  it("falls back to published for an unknown when value", () => {
    const email = parseReleaseEmailConfig({ "release.email.when": "soon" });
    expect(email?.when).toBe("published");
  });
});

describe("waitForPublishedRelease", () => {
  it("reports published once a release with assets appears", async () => {
    const { fetchImpl, githubUrls } = fakeFetch({
      github: (call) => (call < 3 ? new Response("", { status: 404 }) : publishedResponse()),
    });
    const { sleep, waits } = instantSleep();
    const outcome = await waitForPublishedRelease("repo-os/repoos", "v0.6.0", {
      fetchImpl,
      sleep,
    });
    expect(outcome).toEqual({ state: "published" });
    expect(githubUrls[0]).toBe("https://api.github.com/repos/repo-os/repoos/releases/tags/v0.6.0");
    expect(waits.length).toBe(2);
  });

  it("does not count a draft or an asset-less release as published", async () => {
    const { fetchImpl } = fakeFetch({
      github: (call) =>
        call === 1
          ? new Response(JSON.stringify({ draft: true, assets: [{}] }), { status: 200 })
          : new Response(JSON.stringify({ draft: false, assets: [] }), { status: 200 }),
    });
    let now = 0;
    const outcome = await waitForPublishedRelease("repo-os/repoos", "v0.6.0", {
      fetchImpl,
      sleep: async (ms) => {
        now += ms;
      },
      now: () => now,
      publishTimeoutMs: 1000,
      initialDelayMs: 400,
      maxDelayMs: 400,
    });
    expect(outcome.state).toBe("timeout");
  });

  it("times out when GitHub never publishes the release", async () => {
    const { fetchImpl } = fakeFetch({ github: () => new Response("", { status: 404 }) });
    let now = 0;
    const outcome = await waitForPublishedRelease("repo-os/repoos", "v0.6.0", {
      fetchImpl,
      sleep: async (ms) => {
        now += ms;
      },
      now: () => now,
      publishTimeoutMs: 10_000,
      initialDelayMs: 4_000,
      maxDelayMs: 4_000,
    });
    expect(outcome.state).toBe("timeout");
    if (outcome.state === "timeout") {
      expect(outcome.reason).toMatch(/no release/);
      expect(outcome.probe).toBe("not-yet");
    }
  });

  it("records an error answer as a probe error, not as a missing release", async () => {
    const { fetchImpl } = fakeFetch({ github: () => new Response("", { status: 403 }) });
    let now = 0;
    const outcome = await waitForPublishedRelease("repo-os/repoos", "v0.6.0", {
      fetchImpl,
      sleep: async (ms) => {
        now += ms;
      },
      now: () => now,
      publishTimeoutMs: 10_000,
      initialDelayMs: 4_000,
      maxDelayMs: 4_000,
    });
    expect(outcome.state).toBe("timeout");
    if (outcome.state === "timeout") {
      expect(outcome.probe).toBe("http-error");
      expect(outcome.reason).toMatch(/403/);
    }
  });

  it("is unavailable when the first look cannot reach GitHub", async () => {
    const fetchImpl = (async () => {
      throw new Error("getaddrinfo ENOTFOUND api.github.com");
    }) as typeof fetch;
    const outcome = await waitForPublishedRelease("repo-os/repoos", "v0.6.0", {
      fetchImpl,
      sleep: instantSleep().sleep,
    });
    expect(outcome.state).toBe("unavailable");
  });

  it("keeps waiting when a 200 answer is not JSON, instead of sending at the tag", async () => {
    const fake = fakeFetch({
      github: (call) =>
        call === 1
          ? new Response("<html>Sign in to the network</html>", { status: 200 })
          : publishedResponse(),
    });
    const outcome = await waitForPublishedRelease("repo-os/repoos", "v0.6.0", {
      fetchImpl: fake.fetchImpl,
      sleep: instantSleep().sleep,
    });
    expect(outcome.state).toBe("published");
    expect(fake.githubCalls()).toBe(2);
  });
});

describe("deliverCutReleaseEmail", () => {
  it("sends one email per recipient when tagged, then never again for that version", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "tagged" });
    const fake = fakeFetch();
    const deps: ReleaseEmailDeps = { fetchImpl: fake.fetchImpl };

    const first = await deliverCutReleaseEmail(config, entry(), {}, deps);
    expect(first?.status).toBe("sent");
    expect(fake.resendTo).toEqual(RECIPIENTS);

    const second = await deliverCutReleaseEmail(config, entry(), {}, deps);
    expect(second?.status).toBe("sent");
    expect(fake.resendTo).toEqual(RECIPIENTS);
  });

  it("keeps recipients already accepted when a later local write throws, so Resend does not mail them twice", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "tagged" });
    const fake = fakeFetch();
    const logTmp = join(root, ".repoos", "release-emails.json.tmp");
    // Make the write that follows the first accepted recipient fail (the temp
    // file path is a directory), then clear the obstacle once the catch logs.
    const accepted = fake.fetchImpl;
    let first = true;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await accepted(input, init);
      if (first && String(input) === "https://api.resend.com/emails") {
        first = false;
        mkdirSync(logTmp, { recursive: true });
      }
      return res;
    }) as typeof fetch;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {
      rmdirSync(logTmp);
    });

    const record = await deliverCutReleaseEmail(config, entry(), {}, { fetchImpl });
    errorSpy.mockRestore();
    expect(record?.status).toBe("failed");
    expect(record?.sentTo).toEqual([RECIPIENTS[0]]);

    const resent = await resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fake.fetchImpl });
    expect(resent.status).toBe("sent");
    // Recipient 1 was mailed once in total; recipient 2 on the resend.
    expect(fake.resendTo).toEqual([RECIPIENTS[0], RECIPIENTS[1]]);
  });

  it("Resend keeps accepted recipients when a local write throws, and a second Resend mails only the rest", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "tagged" });
    const fake = fakeFetch();
    const logTmp = join(root, ".repoos", "release-emails.json.tmp");
    let blockFirst = true;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await fake.fetchImpl(input, init);
      if (blockFirst && String(input) === "https://api.resend.com/emails") {
        blockFirst = false;
        mkdirSync(logTmp, { recursive: true });
      }
      return res;
    }) as typeof fetch;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {
      rmdirSync(logTmp);
    });

    const failed = await resendReleaseEmail(config, "0.6.0", {}, { fetchImpl });
    errorSpy.mockRestore();
    expect(failed.status).toBe("failed");
    expect(failed.sentTo).toEqual([RECIPIENTS[0]]);

    const second = await resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fake.fetchImpl });
    expect(second.status).toBe("sent");
    expect(fake.resendTo).toEqual([RECIPIENTS[0], RECIPIENTS[1]]);
  });

  it("a Resend that fails on a corrupt log releases its in-flight claim, so a repaired log can be resent", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "tagged" });
    const fake = fakeFetch();
    const logFile = join(root, ".repoos", "release-emails.json");
    writeFileSync(logFile, "{ not json", "utf8");

    await expect(
      resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fake.fetchImpl }),
    ).rejects.toThrow(/Could not parse/);

    writeFileSync(logFile, "{}\n", "utf8");
    const resent = await resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fake.fetchImpl });
    expect(resent.status).toBe("sent");
    expect(fake.resendTo).toEqual(RECIPIENTS);
  });

  it("two concurrent Resends cannot both send: the second is refused before any await", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "tagged" });
    const fake = fakeFetch();
    const results = await Promise.allSettled([
      resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fake.fetchImpl }),
      resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fake.fetchImpl }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(fake.resendTo).toEqual(RECIPIENTS);
  });

  it("sends nothing when the feature is off", async () => {
    const config = makeConfig({ enabled: false });
    const fake = fakeFetch();
    const record = await deliverCutReleaseEmail(config, entry(), {}, { fetchImpl: fake.fetchImpl });
    expect(record).toBeNull();
    expect(fake.resendTo).toEqual([]);
    expect(fake.githubCalls()).toBe(0);
  });

  it("skips prereleases unless includePrereleases is on", async () => {
    const pre = entry({ version: "0.6.0-beta.1", tag: "v0.6.0-beta.1" });
    const fake = fakeFetch();
    const skipped = await deliverCutReleaseEmail(
      makeConfig({ when: "tagged" }),
      pre,
      {},
      { fetchImpl: fake.fetchImpl },
    );
    expect(skipped?.status).toBe("skipped");
    expect(fake.resendTo).toEqual([]);

    const sent = await deliverCutReleaseEmail(
      makeConfig({ when: "tagged", includePrereleases: true }),
      pre,
      {},
      { fetchImpl: fake.fetchImpl },
    );
    expect(sent?.status).toBe("sent");
  });

  it("explains rather than sends when no email provider is configured", async () => {
    const fake = fakeFetch();
    const record = await deliverCutReleaseEmail(
      makeConfig({ when: "tagged" }, { provider: false }),
      entry(),
      {},
      { fetchImpl: fake.fetchImpl },
    );
    expect(record?.status).toBe("skipped");
    expect(record?.reason).toMatch(/email provider/i);
    expect(fake.resendTo).toEqual([]);
  });

  it("waits for GitHub to publish before sending when a repository is set", async () => {
    const fake = fakeFetch({
      github: (call) => (call < 2 ? new Response("", { status: 404 }) : publishedResponse()),
    });
    const { sleep } = instantSleep();
    const record = await deliverCutReleaseEmail(
      makeConfig({ when: "published" }, { repository: "repo-os/repoos" }),
      entry(),
      {},
      { fetchImpl: fake.fetchImpl, sleep },
    );
    expect(record?.status).toBe("sent");
    expect(fake.resendTo).toEqual(RECIPIENTS);
    expect(fake.githubCalls()).toBe(2);
  });

  it("records a failure and sends nothing when GitHub never publishes", async () => {
    const fake = fakeFetch({ github: () => new Response("", { status: 404 }) });
    let now = 0;
    const record = await deliverCutReleaseEmail(
      makeConfig({ when: "published" }, { repository: "repo-os/repoos" }),
      entry(),
      {},
      {
        fetchImpl: fake.fetchImpl,
        sleep: async (ms) => {
          now += ms;
        },
        now: () => now,
        publishTimeoutMs: 5_000,
        initialDelayMs: 2_000,
        maxDelayMs: 2_000,
      },
    );
    expect(record?.status).toBe("failed");
    expect(record?.reason).toMatch(/not on GitHub/);
    expect(fake.resendTo).toEqual([]);
  });

  it("says GitHub could not be checked when the timeout was a rate limit, not a missing release", async () => {
    const fake = fakeFetch({ github: () => new Response("rate limited", { status: 429 }) });
    let now = 0;
    const record = await deliverCutReleaseEmail(
      makeConfig({ when: "published" }, { repository: "repo-os/repoos" }),
      entry(),
      {},
      {
        fetchImpl: fake.fetchImpl,
        sleep: async (ms) => {
          now += ms;
        },
        now: () => now,
        publishTimeoutMs: 5_000,
        initialDelayMs: 2_000,
        maxDelayMs: 2_000,
      },
    );
    expect(record?.status).toBe("failed");
    // A rate limit is our blind spot, not a missing release: never claim the tag is absent.
    expect(record?.reason).toMatch(/could not be checked/);
    expect(record?.reason).not.toMatch(/not on GitHub/);
    expect(fake.resendTo).toEqual([]);
  });

  it("falls back to sending at the tag when there is no repository", async () => {
    const fake = fakeFetch();
    const record = await deliverCutReleaseEmail(
      makeConfig({ when: "published" }),
      entry(),
      {},
      { fetchImpl: fake.fetchImpl },
    );
    expect(record?.status).toBe("sent");
    expect(fake.githubCalls()).toBe(0);
  });

  it("falls back to sending at the tag when GitHub cannot be reached at all", async () => {
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "https://api.resend.com/emails") {
        return new Response("{}", { status: 200 });
      }
      void init;
      throw new Error("offline");
    }) as typeof fetch;
    const record = await deliverCutReleaseEmail(
      makeConfig({ when: "published" }, { repository: "repo-os/repoos" }),
      entry(),
      {},
      { fetchImpl, sleep: instantSleep().sleep },
    );
    expect(record?.status).toBe("sent");
    expect(record?.reason).toMatch(/could not be checked/);
  });

  it("records a partial failure and lets Resend retry only the rest", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "tagged" });
    const flaky = fakeFetch({ resendFailFor: RECIPIENTS[1] });
    const first = await deliverCutReleaseEmail(config, entry(), {}, { fetchImpl: flaky.fetchImpl });
    expect(first?.status).toBe("failed");
    expect(first?.sentTo).toEqual([RECIPIENTS[0]]);
    expect(first?.reason).toMatch(/Sent to 1 of 2/);
    expect(flaky.resendTo).toEqual([RECIPIENTS[0]]);

    const healthy = fakeFetch();
    const retried = await resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: healthy.fetchImpl });
    expect(retried.status).toBe("sent");
    expect(healthy.resendTo).toEqual([RECIPIENTS[1]]);
    expect(readReleaseEmailLog(config)["0.6.0"]?.sentTo).toEqual(RECIPIENTS);
  });

  it("stores the release entry's known issues in the rendered email", async () => {
    writeHistory([entry({ knownIssues: "- Dark mode toggle lags" })]);
    const config = makeConfig({ when: "tagged" });
    const preview = previewReleaseEmail(config, "0.6.0");
    expect(preview.html).toContain("Dark mode toggle lags");
    expect(preview.recipients).toEqual(RECIPIENTS);
  });
});

describe("resendReleaseEmail", () => {
  it("refuses when the feature is off, so a stray click cannot send", async () => {
    writeHistory([entry()]);
    await expect(
      resendReleaseEmail(
        makeConfig({ enabled: false }),
        "0.6.0",
        {},
        { fetchImpl: fakeFetch().fetchImpl },
      ),
    ).rejects.toThrow(/turn them on/i);
  });

  it("refuses a version with no recorded release notes", async () => {
    writeHistory([entry()]);
    await expect(
      resendReleaseEmail(makeConfig(), "9.9.9", {}, { fetchImpl: fakeFetch().fetchImpl }),
    ).rejects.toThrow(/No release notes/);
  });

  it("does nothing on the wire when every recipient already has the email", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "tagged" });
    const fake = fakeFetch();
    await deliverCutReleaseEmail(config, entry(), {}, { fetchImpl: fake.fetchImpl });
    const again = await resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fake.fetchImpl });
    expect(again.status).toBe("sent");
    expect(fake.resendTo).toEqual(RECIPIENTS);
  });

  // A resend after a restart reads the orphaned `pending` record as `failed`
  // and would otherwise send at once. When `when` is `published` the gate must
  // still hold, so a person cannot announce a version GitHub has not served yet.
  it("refuses to send when a published release is not on GitHub yet", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "published" }, { repository: "repo-os/repoos" });
    const fake = fakeFetch({ github: () => new Response("not found", { status: 404 }) });
    await expect(
      resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fake.fetchImpl }),
    ).rejects.toThrow(/not.*published yet/i);
    expect(fake.resendTo).toEqual([]);
  });

  it("sends once GitHub serves the published release", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "published" }, { repository: "repo-os/repoos" });
    const fake = fakeFetch({ github: () => publishedResponse() });
    const record = await resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fake.fetchImpl });
    expect(record.status).toBe("sent");
    expect(fake.resendTo).toEqual(RECIPIENTS);
  });

  it("sends at the tag when GitHub cannot be reached, matching the automatic fallback", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "published" }, { repository: "repo-os/repoos" });
    const fake = fakeFetch({
      github: () => {
        throw new Error("getaddrinfo ENOTFOUND");
      },
    });
    const record = await resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fake.fetchImpl });
    expect(record.status).toBe("sent");
    expect(fake.resendTo).toEqual(RECIPIENTS);
  });

  it("keeps waiting, not sending, when GitHub answers an error status", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "published" }, { repository: "repo-os/repoos" });
    const fake = fakeFetch({ github: () => new Response("rate limited", { status: 403 }) });
    await expect(
      resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fake.fetchImpl }),
    ).rejects.toThrow(/could not be checked/i);
    expect(fake.resendTo).toEqual([]);
  });
});

describe("restart and failure recovery", () => {
  it("resumes a pending publish wait after restart and skips accepted recipients", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "published" }, { repository: "repo-os/repoos" });
    writeFileSync(
      join(root, ".repoos", "release-emails.json"),
      JSON.stringify({
        "0.6.0": {
          version: "0.6.0",
          tag: "v0.6.0",
          status: "pending",
          when: "published",
          sentTo: [RECIPIENTS[0]],
          at: new Date().toISOString(),
        },
      }),
    );
    let wake!: () => void;
    const fake = fakeFetch({
      github: (call) => (call === 1 ? new Response("", { status: 404 }) : publishedResponse()),
    });
    const recovery = resumePendingReleaseEmails(config, {
      fetchImpl: fake.fetchImpl,
      sleep: () =>
        new Promise<void>((resolve) => {
          wake = resolve;
        }),
    });
    await vi.waitFor(() => expect(wake).toBeDefined());
    expect(activeReleaseEmailCount()).toBe(1);
    expect(fake.resendTo).toEqual([]);
    wake();
    await recovery;
    expect(fake.resendTo).toEqual([RECIPIENTS[1]]);
    expect(readReleaseEmailLog(config)["0.6.0"].status).toBe("sent");
    expect(activeReleaseEmailCount()).toBe(0);
  });

  it("surfaces pending deliveries that cannot be recovered", async () => {
    const store = memoryAttentionStore();
    wireAttentionNotifications(store, () => undefined);
    const config = makeConfig();
    writeFileSync(
      join(root, ".repoos", "release-emails.json"),
      JSON.stringify({
        "0.6.0": {
          version: "0.6.0",
          tag: "v0.6.0",
          status: "pending",
          when: "published",
          sentTo: [],
          at: new Date().toISOString(),
        },
      }),
    );
    await resumePendingReleaseEmails(config);
    expect(readReleaseEmailLog(config)["0.6.0"].status).toBe("failed");
    expect(store.list()[0]?.detail).toMatch(/notes are missing/i);
  });

  it("reads a pending record left by a restart as failed, and Resend recovers it", async () => {
    writeHistory([entry()]);
    writeFileSync(
      join(root, ".repoos", "release-emails.json"),
      JSON.stringify({
        "0.6.0": {
          version: "0.6.0",
          tag: "v0.6.0",
          status: "pending",
          when: "published",
          sentTo: [],
          reason: "Waiting for GitHub to publish v0.6.0",
          at: "2026-11-10T00:00:00.000Z",
        },
      }),
      "utf8",
    );
    const config = makeConfig({ when: "published" }, { repository: "repo-os/repoos" });
    const record = getReleaseEmailRecord(config, "0.6.0");
    expect(record?.status).toBe("failed");
    expect(record?.reason).toMatch(/restarted/);

    const fake = fakeFetch({ github: () => publishedResponse() });
    const resent = await resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fake.fetchImpl });
    expect(resent.status).toBe("sent");
    expect(fake.resendTo).toEqual(RECIPIENTS);
  });

  it("keeps waiting through an HTTP error on the first look instead of sending early", async () => {
    const fake = fakeFetch({
      github: (call) =>
        call === 1 ? new Response("rate limited", { status: 403 }) : publishedResponse(),
    });
    const outcome = await waitForPublishedRelease("repo-os/repoos", "v0.6.0", {
      fetchImpl: fake.fetchImpl,
      sleep: instantSleep().sleep,
    });
    expect(outcome.state).toBe("published");
    expect(fake.githubCalls()).toBe(2);
  });

  it("writes each accepted recipient before the next send, so a restart mid-loop cannot re-mail it", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "tagged" });
    const base = fakeFetch();
    const onDiskBeforeSecond: string[][] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const to =
        String(input) === "https://api.resend.com/emails"
          ? (JSON.parse(String(init?.body)) as { to: string[] }).to[0]
          : undefined;
      // Whatever is on disk here is all a restart would see if the process died now.
      if (to === RECIPIENTS[1]) {
        onDiskBeforeSecond.push(readReleaseEmailLog(config)["0.6.0"]?.sentTo ?? []);
      }
      return base.fetchImpl(input, init);
    }) as typeof fetch;
    await deliverCutReleaseEmail(config, entry(), {}, { fetchImpl });
    expect(onDiskBeforeSecond).toEqual([[RECIPIENTS[0]]]);
    expect(base.resendTo).toEqual(RECIPIENTS);

    // The restart case: the record the first recipient left behind is read as
    // failed, and Resend mails only the recipient who has not got it yet.
    writeFileSync(
      join(root, ".repoos", "release-emails.json"),
      JSON.stringify({
        "0.6.0": {
          version: "0.6.0",
          tag: "v0.6.0",
          status: "pending",
          when: "tagged",
          sentTo: [RECIPIENTS[0]],
          reason: "Sent to 1 of 2; sending the rest",
          at: "2026-11-10T00:00:00.000Z",
        },
      }),
      "utf8",
    );
    expect(getReleaseEmailRecord(config, "0.6.0")?.status).toBe("failed");
    const resend = fakeFetch();
    await resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: resend.fetchImpl });
    expect(resend.resendTo).toEqual([RECIPIENTS[1]]);
  });

  it("bounds each Resend call with an abort signal so a hung provider cannot stall the send", async () => {
    writeHistory([entry()]);
    const signals: Array<AbortSignal | undefined> = [];
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    await deliverCutReleaseEmail(makeConfig({ when: "tagged" }), entry(), {}, { fetchImpl });
    expect(signals.length).toBe(RECIPIENTS.length);
    for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("puts a failed send on the bell and clears it when Resend succeeds", async () => {
    writeHistory([entry()]);
    const store = memoryAttentionStore();
    wireAttentionNotifications(store, () => undefined);
    const config = makeConfig({ when: "tagged" });
    await deliverCutReleaseEmail(
      config,
      entry(),
      {},
      { fetchImpl: fakeFetch({ resendFailFor: RECIPIENTS[1] }).fetchImpl },
    );
    const raised = store.list();
    expect(raised.map((e) => e.kind)).toEqual(["releaseEmailFailed"]);
    expect(raised[0]?.message).toBe("v0.6.0 email not sent");
    expect(raised[0]?.detail).toMatch(/team-b/);

    await resendReleaseEmail(config, "0.6.0", {}, { fetchImpl: fakeFetch().fetchImpl });
    expect(store.list()).toEqual([]);
  });

  it("puts a missing provider on the bell rather than failing silently", async () => {
    writeHistory([entry()]);
    const store = memoryAttentionStore();
    wireAttentionNotifications(store, () => undefined);
    await deliverCutReleaseEmail(makeConfig({ when: "tagged" }, { provider: false }), entry());
    expect(store.list().map((e) => e.kind)).toEqual(["releaseEmailFailed"]);
  });

  it("surfaces a record that cannot be read when the detached start runs", async () => {
    writeHistory([entry()]);
    const store = memoryAttentionStore();
    wireAttentionNotifications(store, () => undefined);
    writeFileSync(join(root, ".repoos", "release-emails.json"), "{not json", "utf8");
    const errors = console.error;
    console.error = () => undefined;
    try {
      startCutReleaseEmail(
        makeConfig({ when: "tagged" }),
        entry(),
        {},
        {
          fetchImpl: fakeFetch().fetchImpl,
        },
      );
      for (let i = 0; i < 50 && store.list().length === 0; i++) {
        await new Promise((done) => setTimeout(done, 0));
      }
    } finally {
      console.error = errors;
    }
    const raised = store.list();
    expect(raised.map((e) => e.kind)).toEqual(["releaseEmailFailed"]);
    expect(raised[0]?.detail).toMatch(/Could not parse/);
  });
});

/** An in-memory attention store, so the bell lifecycle can be asserted without disk. */
function memoryAttentionStore(): AttentionEventStore & { list(): RecordedAttentionEvent[] } {
  const events = new Map<string, RecordedAttentionEvent>();
  return {
    record(event) {
      const full = {
        ...event,
        id: event.id ?? `${event.kind}:${event.at}`,
      } as RecordedAttentionEvent;
      events.set(full.id, full);
      return full;
    },
    remove(id) {
      events.delete(id);
    },
    list() {
      return [...events.values()];
    },
  };
}

describe("release history round trip", () => {
  it("keeps knownIssues through readReleaseHistory and drops empty ones", () => {
    writeHistory([
      entry({ knownIssues: "- one" }),
      entry({ version: "0.5.9", tag: "v0.5.9", knownIssues: "   " }),
    ]);
    const releases = readReleaseHistory(root).releases;
    expect(releases[0]?.knownIssues).toBe("- one");
    expect(releases[1]?.knownIssues).toBeUndefined();
  });
});

describe("Settings placement", () => {
  it("renders every release.email key under the Release emails section", async () => {
    const { generalSectionForKey, GENERAL_FIELD_SECTIONS, GENERAL_SECTIONS } =
      await import("../src/settings-location");
    for (const key of [
      "release.email.enabled",
      "release.email.to",
      "release.email.when",
      "release.email.includePrereleases",
    ]) {
      expect(generalSectionForKey(key)).toBe("release-emails");
    }
    expect(GENERAL_SECTIONS.map((s: { id: string }) => s.id)).toContain("release-emails");
    expect(GENERAL_FIELD_SECTIONS).toContain("release-emails");
  });
});

describe("release email routes", () => {
  // The handlers take a plain request and response. Every send path stays off
  // the network: the tests only reach refusals, previews and recorded state.
  function fakeReq(url: string, body?: unknown): IncomingMessage {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    return Object.assign(req, { url }) as unknown as IncomingMessage;
  }
  function fakeRes() {
    const out = { status: 0, body: undefined as unknown };
    const res = {
      writeHead(status: number) {
        out.status = status;
        return res;
      },
      end(payload: string) {
        out.body = JSON.parse(payload);
      },
    };
    return { res: res as unknown as ServerResponse, out };
  }
  function ctxFor(config: RepoOSConfig): RouteContext {
    return { config } as unknown as RouteContext;
  }

  it("reports the recorded email state for a version", async () => {
    writeHistory([entry()]);
    const config = makeConfig({ when: "tagged" });
    await deliverCutReleaseEmail(config, entry(), {}, { fetchImpl: fakeFetch().fetchImpl });
    const { res, out } = fakeRes();
    await getReleaseEmail(ctxFor(config), fakeReq("/api/release/email?version=0.6.0"), res, {});
    expect(out.status).toBe(200);
    const body = out.body as {
      enabled: boolean;
      providerConfigured: boolean;
      record: { status: string };
    };
    expect(body.enabled).toBe(true);
    expect(body.providerConfigured).toBe(true);
    expect(body.record?.status).toBe("sent");
  });

  it("renders the preview for a recorded version without sending", async () => {
    writeHistory([entry()]);
    const { res, out } = fakeRes();
    await getReleaseEmailPreview(
      ctxFor(makeConfig()),
      fakeReq("/api/release/email/preview?version=0.6.0"),
      res,
      {},
    );
    expect(out.status).toBe(200);
    expect((out.body as { subject: string }).subject).toMatch(/v0\.6\.0 released/);
  });

  it("answers 404 to a preview for a version with no release notes", async () => {
    writeHistory([entry()]);
    const { res, out } = fakeRes();
    await getReleaseEmailPreview(
      ctxFor(makeConfig()),
      fakeReq("/api/release/email/preview?version=9.9.9"),
      res,
      {},
    );
    expect(out.status).toBe(404);
  });

  it("answers a JSON error, not a bare 500, when release-history.json is malformed", async () => {
    writeFileSync(join(root, "release-history.json"), "{ not json", "utf8");
    const { res, out } = fakeRes();
    await getReleaseEmailPreview(
      ctxFor(makeConfig()),
      fakeReq("/api/release/email/preview"),
      res,
      {},
    );
    expect(out.status).toBe(404);
    expect((out.body as { error: string }).error).toBeTypeOf("string");
  });

  it("requires a version on the Resend route", async () => {
    const { res, out } = fakeRes();
    await sendReleaseEmailNow(
      ctxFor(makeConfig()),
      fakeReq("/api/release/email/send", {}),
      res,
      {},
    );
    expect(out.status).toBe(400);
  });

  it("refuses a Resend while the feature is off, before anything is sent", async () => {
    writeHistory([entry()]);
    const { res, out } = fakeRes();
    await sendReleaseEmailNow(
      ctxFor(makeConfig({ enabled: false })),
      fakeReq("/api/release/email/send", { version: "0.6.0" }),
      res,
      {},
    );
    expect(out.status).toBe(409);
    expect((out.body as { error: string }).error).toMatch(/turn them on/i);
  });
});

describe("[release.email] without a [release] block", () => {
  it("still reads the email options and warns that no email will be sent", () => {
    writeFileSync(
      join(root, "repoos.toml"),
      '[release.email]\nenabled = true\nto = ["team@example.com"]\n',
      "utf8",
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const config = loadConfig(root);
      expect(config.release?.enabled).not.toBe(true);
      expect(config.release?.email?.enabled).toBe(true);
      expect(config.release?.email?.to).toEqual(["team@example.com"]);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/\[release\] enabled is not true/));
    } finally {
      warn.mockRestore();
    }
  });

  it("does not warn when [release] is enabled alongside the email block", () => {
    writeFileSync(
      join(root, "repoos.toml"),
      '[release]\nenabled = true\n\n[release.email]\nenabled = true\nto = ["team@example.com"]\n',
      "utf8",
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(loadConfig(root).release?.email?.enabled).toBe(true);
      expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/\[release\] enabled/));
    } finally {
      warn.mockRestore();
    }
  });
});

describe("Settings recipient list", () => {
  it("rejects a malformed address in release.email.to and names it", async () => {
    const { patchConfig } = await import("../../server/routes/config.js");
    const out = { status: 0, body: undefined as unknown };
    const res = {
      writeHead(status: number) {
        out.status = status;
        return res;
      },
      end(payload: string) {
        out.body = JSON.parse(payload);
      },
    } as unknown as ServerResponse;
    const req = Readable.from([
      Buffer.from(JSON.stringify({ "release.email.to": ["team at example"] })),
    ]);
    await patchConfig(
      { config: makeConfig(), repoos: {}, index: {} } as unknown as RouteContext,
      Object.assign(req, { url: "/api/config" }) as unknown as IncomingMessage,
      res,
      {},
    );
    expect(out.status).toBe(400);
    expect((out.body as { error: string }).error).toMatch(
      /team at example is not an email address/,
    );
  });

  it("rejects a recipient list that is not an array", async () => {
    const { patchConfig } = await import("../../server/routes/config.js");
    const out = { status: 0, body: undefined as unknown };
    const res = {
      writeHead(status: number) {
        out.status = status;
        return res;
      },
      end(payload: string) {
        out.body = JSON.parse(payload);
      },
    } as unknown as ServerResponse;
    const req = Readable.from([
      Buffer.from(JSON.stringify({ "release.email.to": "team@example.test" })),
    ]);
    await patchConfig(
      { config: makeConfig(), repoos: {}, index: {} } as unknown as RouteContext,
      Object.assign(req, { url: "/api/config" }) as unknown as IncomingMessage,
      res,
      {},
    );
    expect(out.status).toBe(400);
    expect((out.body as { error: string }).error).toMatch(/must be an array of addresses/);
  });
});

describe("repoos release email --preview (#1092)", () => {
  it("refreshes legacy saved summaries in previews", () => {
    writeHistory([entry({ notes: "- fix(1352): needs-input alerts carry blocking questions" })]);
    writeFileSync(
      join(root, ".repoos", "release-emails.json"),
      JSON.stringify({
        "0.6.0": {
          version: "0.6.0",
          summary: {
            version: 2,
            headline: "Merge branch old",
            tldr: "WIP",
            highlights: [],
          },
        },
      }),
    );
    const preview = previewReleaseEmail(makeConfig(), "0.6.0");
    expect(preview.subject).toContain("needs-input alerts");
    expect(preview.subject).not.toContain("fix(1352)");
    expect(preview.text).not.toContain("Merge branch old");
  });

  it("prints subject, HTML and text for a recorded version", async () => {
    writeHistory([entry()]);
    const preview = previewReleaseEmail(makeConfig(), "0.6.0");
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const requestOk = vi.spyOn(RepoOsApi.prototype, "requestOk").mockResolvedValue({
      subject: preview.subject,
      html: preview.html,
      text: preview.text,
      recipients: preview.recipients,
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await cmdRelease(["email", "--preview", "0.6.0"]);
    expect(code).toBe(0);
    expect(requestOk).toHaveBeenCalledWith("GET", "/api/release/email/preview?version=0.6.0");
    const out = log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out).toContain(`Subject: ${preview.subject}`);
    expect(out).toContain(preview.html);
    expect(out).toContain(preview.text);
    log.mockRestore();
    health.mockRestore();
    requestOk.mockRestore();
  });

  it("reports an error for an unknown version", async () => {
    writeHistory([entry()]);
    const health = vi.spyOn(RepoOsApi.prototype, "health").mockResolvedValue(true);
    const requestOk = vi
      .spyOn(RepoOsApi.prototype, "requestOk")
      .mockRejectedValue(
        new RepoOsApiError("No release notes are recorded for version 9.9.9.", 404),
      );
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await cmdRelease(["email", "--preview", "9.9.9"]);
    expect(code).toBe(1);
    expect(requestOk).toHaveBeenCalledWith("GET", "/api/release/email/preview?version=9.9.9");
    expect(String(err.mock.calls[0]?.[0])).toMatch(/9\.9\.9/);
    err.mockRestore();
    health.mockRestore();
    requestOk.mockRestore();
  });
});
