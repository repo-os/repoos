/**
 * Release emails (#1071): one email per recipient when a stable release goes
 * out, sent through the shared provider (server/email.ts).
 *
 * Three decisions shape this module:
 *
 * - "Published" means GitHub serves the release with its assets. A git hook
 *   would fire on the tag push, before CI has built anything, and the email
 *   would link to a download that does not exist yet. So with a GitHub
 *   `[release].repository` we poll the public releases API (plain `fetch`, no
 *   token) and fall back to sending at the tag when there is no repository or
 *   no network.
 * - Sends are recorded per version in a gitignored file under the cache dir,
 *   so a restart or a retried cut never double-sends. Only the explicit Resend
 *   button sends again, and it only goes to recipients who did not get it.
 * - Nothing here can fail a release. Every entry point reports into the record
 *   instead of throwing.
 */

import { readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { RepoOSConfig, ReleaseEmailConfig } from "../core/types.js";
import { projectDisplayName } from "../core/config.js";
import { webOrigin } from "./notifications/link.js";
import { readReleaseHistory, type ReleaseHistoryEntry } from "./release-history.js";
import { emailProviderConfigured, sendEmail } from "./email.js";
import {
  notifyAttentionReleaseEmail,
  notifyAttentionReleaseEmailCleared,
} from "./attention-notify.js";

export const RELEASE_EMAIL_LOG_FILE = "release-emails.json";
const UNSUBSCRIBE_FILE = "release-email-unsubscribes.json";

function readUnsubscribeState(config: RepoOSConfig): {
  tokens: Record<string, string>;
  unsubscribed: string[];
} {
  try {
    const value = JSON.parse(
      readFileSync(join(config.root, config.cacheDir ?? ".repoos", UNSUBSCRIBE_FILE), "utf8"),
    );
    return { tokens: value.tokens ?? {}, unsubscribed: value.unsubscribed ?? [] };
  } catch {
    return { tokens: {}, unsubscribed: [] };
  }
}

function writeUnsubscribeState(
  config: RepoOSConfig,
  state: { tokens: Record<string, string>; unsubscribed: string[] },
): void {
  const dir = join(config.root, config.cacheDir ?? ".repoos");
  writeFileSync(join(dir, `${UNSUBSCRIBE_FILE}.tmp`), JSON.stringify(state, null, 2), "utf8");
  renameSync(join(dir, `${UNSUBSCRIBE_FILE}.tmp`), join(dir, UNSUBSCRIBE_FILE));
}

export function createReleaseUnsubscribeUrl(
  config: RepoOSConfig,
  address: string,
  origin: string,
): string {
  const state = readUnsubscribeState(config);
  const token = randomBytes(24).toString("hex");
  state.tokens[token] = address;
  writeUnsubscribeState(config, state);
  return `${origin.endsWith("/") ? origin.slice(0, -1) : origin}/api/release/email/unsubscribe?token=${token}`;
}

export function unsubscribeReleaseEmail(config: RepoOSConfig, token: string): boolean {
  const state = readUnsubscribeState(config);
  const address = state.tokens[token];
  if (!address) return false;
  delete state.tokens[token];
  if (!state.unsubscribed.includes(address)) state.unsubscribed.push(address);
  writeUnsubscribeState(config, state);
  return true;
}

export type ReleaseEmailStatus = "pending" | "sent" | "failed" | "skipped";

/** One release's email state. Keyed by version in `release-emails.json`. */
export interface ReleaseEmailRecord {
  version: string;
  tag: string;
  status: ReleaseEmailStatus;
  /** The `when` in force when the record was written. */
  when: "published" | "tagged";
  /** Addresses the provider accepted. Resend only targets the rest. */
  sentTo: string[];
  /** Human-readable detail for pending, failed and skipped states. */
  reason?: string;
  summary?: ReleaseEmailSummary;
  /** ISO time the record last changed. */
  at: string;
}

/** Per-cut context the renderer needs that the release record does not carry. */
export interface ReleaseEmailContext {
  /** Shown as the upgrade step when the project ships its own CLI (`repoos upgrade`). */
  upgradeCommand?: string;
  unsubscribeUrl?: string;
  publicOrigin?: string;
  /** A version-stable summary loaded from the per-release email record. */
  summary?: ReleaseEmailSummary;
}

export interface ReleaseEmailSummary {
  version?: number;
  headline?: string;
  tldr?: string;
  highlights: { name: string; detail: string }[];
}

/** Injected seams so tests never touch the network or the clock. */
export interface ReleaseEmailDeps {
  fetchImpl?: typeof fetch;
  /** Recovery must not announce a release when publication cannot be verified. */
  waitOnInitialUnreachable?: boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** How long to wait for GitHub to publish before giving up. Default one hour. */
  publishTimeoutMs?: number;
  /** First wait after the first probe. Default one minute. */
  initialDelayMs?: number;
  /** Cap on the wait between probes. Default three minutes. */
  maxDelayMs?: number;
}

const GITHUB_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DEFAULT_PUBLISH_TIMEOUT_MS = 60 * 60 * 1000;
const DEFAULT_INITIAL_DELAY_MS = 60 * 1000;
const DEFAULT_MAX_DELAY_MS = 3 * 60 * 1000;

/** Versions with a waiter or a send in progress, so one cut never runs twice. */
const inFlight = new Set<string>();

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

/** Prereleases carry a hyphen suffix: `0.6.0-beta.1`, `0.6.0-rc.2`, `0.6.0-canary.3`. */
export function isPrereleaseVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+-/.test(version.trim());
}

/** The configured GitHub `owner/repo`, or null when it is absent or malformed. */
export function githubRepository(config: RepoOSConfig): string | null {
  const repo = config.release?.repository?.trim() ?? "";
  return GITHUB_REPO.test(repo) ? repo : null;
}

/** Resolve configured owner/repo or an explicit repository URL to web links. */
function repositoryLinks(config: RepoOSConfig, tag: string): { label: string; href: string }[] {
  const raw = config.release?.repository?.trim() ?? "";
  if (!raw) return [];
  let base: URL;
  try {
    base = new URL(raw.includes("://") ? raw : `https://github.com/${raw}`);
  } catch {
    return [];
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") return [];
  const path = base.pathname.endsWith("/") ? base.pathname.slice(0, -1) : base.pathname;
  const github = base.hostname.toLowerCase() === "github.com";
  const release = github
    ? `${path}/releases/tag/${encodeURIComponent(tag)}`
    : `${path}/-/releases/tag/${encodeURIComponent(tag)}`;
  const changelog = github
    ? `${path}/blob/${encodeURIComponent(tag)}/CHANGELOG.md`
    : `${path}/-/blob/${encodeURIComponent(tag)}/CHANGELOG.md`;
  return [
    {
      label: github ? "Release on GitHub" : "Release page",
      href: new URL(release, base.origin).href,
    },
    { label: "Changelog", href: new URL(changelog, base.origin).href },
  ];
}

/** A conventional-commit lead such as `fix: `, `feat(scope): ` or `feat!: `. */
const CONVENTIONAL_LEAD = /^[a-z]+(?:\([^)]*\))?!?:\s*/i;
/** User-facing commit types that rank first in Highlights (breaking `!` forms included). */
const RANKED_COMMIT = /^(?:fix|feat)(?:\([^)]*\))?!?:/i;

function shortenPhrase(text: string, limit: number): string {
  if (limit <= 0) return "";
  if (text.length <= limit) return text;
  const cut = limit - 1;
  const prefix = (
    /\s/.test(text[cut]!) ? text.slice(0, cut) : text.slice(0, cut).replace(/(?:^|\s+)\S+$/, "")
  ).trimEnd();
  // A single overlong token has no word boundary: cut it with an ellipsis, never drop it.
  return `${prefix || text.slice(0, cut).trimEnd()}…`;
}

function deduplicateNoteLines(markdown: string): string {
  const seen = new Set<string>();
  return markdown
    .split(/\r?\n/)
    .filter((line) => {
      const key = line.trim();
      if (!key || /^#{1,6}\s/.test(key)) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join("\n");
}

function noteItems(markdown: string): { name: string; detail: string }[] {
  const items: { name: string; detail: string }[] = [];
  let heading = "";
  let paragraph: string[] = [];
  const splitSentence = (text: string): { first: string; rest: string } => {
    const boundary = text.search(/[.!?](?=\s+[A-Z0-9“"'`([{])/);
    if (boundary < 0) return { first: text.trim(), rest: "" };
    return {
      first: text.slice(0, boundary + 1).trim(),
      rest: text.slice(boundary + 1).trim(),
    };
  };
  const add = (raw: string, isBullet = false): void => {
    const content = raw.replace(/\*\*/g, "").trim();
    if (
      !content ||
      /^changes in this release:?$/i.test(content) ||
      /^(?:merge\b|wip\b|(?:chore(?:\([^)]*\))?:\s*)?checkpoint\b)/i.test(content)
    )
      return;
    const { first, rest } = splitSentence(content);
    const hasContentHeading =
      heading && !/^(highlights?|features?|fixes?|improvements?|other)$/i.test(heading);
    // Keep a conventional-commit lead ("feat!: ", "fix(x)!: ") out of the sentence split.
    const commitLead = first.match(CONVENTIONAL_LEAD)?.[0] ?? "";
    const phrase = (commitLead + first.slice(commitLead.length).split(/[.!?]/, 1)[0]!).trim();
    const authored = RANKED_COMMIT.test(phrase)
      ? undefined
      : phrase.match(/^([^:]{1,50}):\s+/)?.[1];
    const name = shortenPhrase(!isBullet && hasContentHeading ? heading : (authored ?? phrase), 64);
    const detail = isBullet || hasContentHeading ? first : rest ? splitSentence(rest).first : first;
    if (name && detail && !items.some((item) => item.name.toLowerCase() === name.toLowerCase()))
      items.push({ name, detail });
  };
  const flush = (): void => {
    if (paragraph.length) add(paragraph.join(" "));
    paragraph = [];
  };
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    const match = line.match(/^#{1,6}\s+(.+)$/);
    if (match) {
      flush();
      heading = match[1]!.trim();
      continue;
    }
    const bullet = line.match(/^[-*]\s+(.+)$/);
    if (bullet) {
      flush();
      add(bullet[1]!, true);
    } else if (line) paragraph.push(line);
    else flush();
  }
  flush();
  return items
    .sort((a, b) => Number(RANKED_COMMIT.test(b.detail)) - Number(RANKED_COMMIT.test(a.detail)))
    .slice(0, 5);
}

/** Summary copy is derived only from stored notes; no model call or invented claims. */
export function summarizeReleaseNotes(markdown: string): ReleaseEmailSummary {
  const items = noteItems(markdown);
  const headline = items[0]?.name.replace(/[.!?]+$/, "").trim();
  const highlights = items.map(({ name, detail }) => ({
    name,
    detail: detail.replace(/[.!?]+$/, "."),
  }));
  const summarySentences = highlights.map(({ name, detail }) => {
    const firstSentence = detail.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? detail;
    return firstSentence.toLowerCase().startsWith(name.replace(/…$/, "").toLowerCase())
      ? firstSentence
      : name + ": " + firstSentence;
  });
  const tldrParts: string[] = [];
  for (const sentence of summarySentences) {
    const currentWordCount = tldrParts.join(" ").split(/\s+/).filter(Boolean).length;
    if (currentWordCount + sentence.split(/\s+/).length > 50) break;
    tldrParts.push(sentence);
    if (tldrParts.length === 2) break;
  }
  const tldr = tldrParts.length ? tldrParts.join(" ") : undefined;
  return {
    version: 2,
    ...(headline ? { headline } : {}),
    tldr:
      tldr ??
      (markdown.trim() && !items.length ? "No user-facing changes in this release." : undefined),
    highlights,
  };
}

function currentSummary(
  summary: ReleaseEmailSummary | undefined,
  notes: string,
): ReleaseEmailSummary {
  return summary?.version === 2 ? summary : summarizeReleaseNotes(notes);
}

/** If the detail already states the headline, render the complete sentence only once. */
function highlightRepeatsName(name: string, detail: string): boolean {
  const prefix = name
    .replace(/…$/, "")
    .replace(/[.!?]+$/, "")
    .trim()
    .toLowerCase();
  const normalizedDetail = detail.trim().toLowerCase();
  if (!prefix || !normalizedDetail.startsWith(prefix)) return false;
  const next = normalizedDetail.slice(prefix.length, prefix.length + 1);
  return !next || /[\s.,:;!?]/.test(next);
}

function noteSections(markdown: string): { title: string; body: string }[] {
  const sections: { title: string; lines: string[] }[] = [];
  let current = { title: "", lines: [] as string[] };
  const flush = (): void => {
    if (!current.lines.some((part) => part.trim())) return;
    const existing = sections.find((section) => section.title === current.title);
    if (existing && current.title) existing.lines.push("", ...current.lines);
    else sections.push(current);
  };
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      flush();
      current = { title: heading[1]!.trim(), lines: [] };
    } else current.lines.push(line);
  }
  flush();
  if (sections.length === 1 && /^other$/i.test(sections[0]!.title)) sections[0]!.title = "";
  return sections.map(({ title, lines }) => ({ title, body: lines.join("\n").trim() }));
}

function releaseName(config: RepoOSConfig): string {
  const configured = config.release?.name?.trim() || projectDisplayName(config.root);
  return configured.replace(/^publish\s+/i, "").trim() || projectDisplayName(config.root);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Inline markdown on already-escaped text: code, bold, and http(s) links only. */
function inlineHtml(escaped: string): string {
  return escaped
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
}

/**
 * The release-notes subset of markdown the email understands: headings become
 * group labels, `-`/`*` lines become lists, anything else is a paragraph.
 * Everything is escaped before any tag is added, so notes cannot inject markup.
 */
export function markdownToHtml(markdown: string): string {
  const out: string[] = [];
  let list: string[] | null = null;
  let paragraph: string[] = [];
  const flush = (): void => {
    if (paragraph.length) out.push(`<p>${inlineHtml(paragraph.join(" "))}</p>`);
    paragraph = [];
    if (list) out.push(`<ul>${list.join("")}</ul>`);
    list = null;
  };
  for (const raw of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const line = escapeHtml(raw.trim());
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    const bullet = line.match(/^[-*]\s+(.*)$/);
    if (!line) {
      flush();
    } else if (heading) {
      flush();
      out.push(`<h3 style="margin: 20px 0 8px; font-size: 16px;">${inlineHtml(heading[1]!)}</h3>`);
    } else if (bullet) {
      if (paragraph.length) {
        out.push(`<p>${inlineHtml(paragraph.join(" "))}</p>`);
        paragraph = [];
      }
      list ??= [];
      list.push(`<li style="margin: 4px 0;">${inlineHtml(bullet[1]!)}</li>`);
    } else {
      if (list) {
        out.push(`<ul>${list.join("")}</ul>`);
        list = null;
      }
      paragraph.push(line);
    }
  }
  flush();
  return out.join("\n");
}

/** Plain-text alternative: the same structure without markup. */
export function markdownToText(markdown: string): string {
  return markdown
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .map((line) => line.replace(/^#{1,6}\s+(.*)$/, (_, title: string) => title.toUpperCase()))
    .map((line) => line.replace(/^\*\s+/, "- "))
    .map((line) => line.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1"))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface RenderedReleaseEmail {
  subject: string;
  html: string;
  text: string;
}

/**
 * Subject, HTML and plain-text bodies for one release. Pure: no I/O and no
 * clock, so the preview and the send render identically.
 */
export function renderReleaseEmail(
  config: RepoOSConfig,
  entry: ReleaseHistoryEntry,
  context: ReleaseEmailContext = {},
): RenderedReleaseEmail {
  const project = releaseName(config);
  const summary = context.summary ?? summarizeReleaseNotes(entry.notes);
  const subjectBase = `${project} v${entry.version} released`;
  // Use the top headline only when it fits whole; otherwise its lead phrase before a
  // colon if that fits; otherwise no headline. Never a cut-off subject.
  const subjectBudget = 78 - subjectBase.length - 3;
  // Drop a conventional-commit prefix ("fix(1352): ") so the subject is the description.
  const subjectSource = summary.headline?.replace(/^[a-z]+(?:\([^)]*\))?!?:\s+/i, "");
  const subjectHeadline =
    [subjectSource, subjectSource?.split(":")[0]?.trim()].find(
      (candidate): candidate is string =>
        !!candidate && candidate.length > 0 && candidate.length <= subjectBudget,
    ) ?? "";
  const subject = `${subjectBase}${subjectHeadline ? ` — ${subjectHeadline}` : ""}`;
  const notes = deduplicateNoteLines(entry.notes.trim());
  const knownIssues = entry.knownIssues?.trim() ?? "";
  const links = repositoryLinks(config, entry.tag);
  const sections = noteSections(notes);
  const prerelease = isPrereleaseVersion(entry.version);

  const linkHtml = links
    .map(
      (link) =>
        `<li style="margin: 4px 0;"><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></li>`,
    )
    .join("");
  const upgradeHtml = context.upgradeCommand
    ? `<p style="margin: 20px 0 0;">To upgrade: <code>${escapeHtml(context.upgradeCommand)}</code></p>`
    : "";
  const html = [
    `<style>@media(prefers-color-scheme:dark){.release-email{background:#151a22!important;color:#e7edf5!important}.release-email a{color:#8ab4f8!important}}@media(max-width:600px){.release-email{padding:20px 16px!important}}</style>`,
    `<div class="release-email" style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:640px;margin:0 auto;padding:28px 24px;color:#202938;background:#fff;line-height:1.55">`,
    `<p style="margin:0 0 4px;color:#64748b;font-size:13px;font-weight:600">${escapeHtml(project)} release</p>`,
    `<h1 style="margin:0 0 4px;font-size:28px;line-height:1.2">${escapeHtml(project)} v${escapeHtml(entry.version)} is here</h1>`,
    `<p style="margin: 0 0 24px; color: #666; font-size: 14px;">Released ${escapeHtml(entry.date)}${prerelease ? " · prerelease" : ""}</p>`,
    summary.tldr
      ? `<h2 style="margin:24px 0 8px;font-size:18px">TL;DR</h2><p>${escapeHtml(summary.tldr)}</p>`
      : "",
    summary.highlights.length
      ? `<h2 style="margin:24px 0 8px;font-size:18px">Highlights</h2><ul>${summary.highlights.map(({ name, detail }) => `<li style="margin:8px 0">${highlightRepeatsName(name, detail) ? escapeHtml(detail) : `<strong>${escapeHtml(name)}</strong> — ${escapeHtml(detail)}`}</li>`).join("")}</ul>`
      : "",
    `<h2 style="margin:24px 0 8px;font-size:18px">Full release notes</h2>`,
    ...sections.map(
      ({ title, body }) =>
        `${title ? `<h3 style="margin:20px 0 8px;font-size:16px">${escapeHtml(title)}</h3>` : ""}${markdownToHtml(body)}`,
    ),
    notes ? "" : `<p>No release notes were written for this release.</p>`,
    `<h2 style="margin: 24px 0 8px; font-size: 18px;">Known issues</h2>`,
    knownIssues ? markdownToHtml(knownIssues) : `<p>None recorded.</p>`,
    links.length
      ? `<h2 style="margin: 24px 0 8px; font-size: 18px;">Links</h2><ul>${linkHtml}</ul>`
      : "",
    upgradeHtml,
    context.unsubscribeUrl
      ? `<p style="margin-top: 24px; font-size: 12px;"><a href="${escapeHtml(context.unsubscribeUrl)}">Unsubscribe from release emails</a></p>`
      : "",
    `<p style="margin-top: 32px; color: #999; font-size: 12px;">You are receiving this because you are on the ${escapeHtml(project)} release list.</p>`,
    `</div>`,
  ].join("\n");

  const textParts = [
    subject,
    `Released ${entry.date}${prerelease ? " (prerelease)" : ""}`,
    "",
    summary.tldr ? "TL;DR\n" + summary.tldr : "",
    summary.highlights.length
      ? "HIGHLIGHTS\n" +
        summary.highlights
          .map(
            ({ name, detail }) =>
              `- ${highlightRepeatsName(name, detail) ? detail : `${name}: ${detail}`}`,
          )
          .join("\n")
      : "",
    "FULL RELEASE NOTES",
    ...sections.flatMap(({ title, body }) => [
      ...(title ? [title.toUpperCase()] : []),
      markdownToText(body),
      "",
    ]),
    notes ? "" : "No release notes were written for this release.",
    "",
    "KNOWN ISSUES",
    knownIssues ? markdownToText(knownIssues) : "None recorded.",
  ];
  if (links.length) {
    textParts.push("", "LINKS", ...links.map((link) => `${link.label}: ${link.href}`));
  }
  if (context.upgradeCommand) {
    textParts.push("", `To upgrade: ${context.upgradeCommand}`);
  }
  if (context.unsubscribeUrl)
    textParts.push("", `Unsubscribe from release emails: ${context.unsubscribeUrl}`);
  textParts.push("", `You are receiving this because you are on the ${project} release list.`);
  return { subject, html, text: textParts.join("\n") };
}

// ---------------------------------------------------------------------------
// Publish detection
// ---------------------------------------------------------------------------

export type PublishOutcome =
  | { state: "published" }
  /** No network on the first look: caller falls back to sending at the tag. */
  | { state: "unavailable"; reason: string }
  /**
   * Still not on GitHub after the timeout. `probe` records what the last look
   * actually saw, so the caller can say "not published yet" only when GitHub
   * really answered; an error answer (a rate limit, an outage) reads as
   * "could not be checked", never as a claim about the release.
   */
  | { state: "timeout"; reason: string; probe: "not-yet" | "http-error" | "unreachable" };

type Probe =
  | { state: "published" }
  | { state: "not-yet"; reason: string }
  /** GitHub answered with an error status (rate limit, outage): keep waiting. */
  | { state: "http-error"; reason: string }
  /** The request never got an answer: no network. */
  | { state: "unreachable"; reason: string };

/**
 * One public, unauthenticated look at the release. A published release is one
 * that is not a draft and has at least one asset, which is what CI uploads
 * last. A 404 means the release does not exist yet.
 */
async function probeRelease(
  repository: string,
  tag: string,
  fetchImpl: typeof fetch,
): Promise<Probe> {
  const url = `https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`;
  // Only the request itself decides "no network". Anything GitHub or a proxy
  // sends back is an answer, and a non-JSON answer must not look unreachable.
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "repoos" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    return {
      state: "unreachable",
      reason: `Could not reach GitHub: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (res.status === 404)
    return { state: "not-yet", reason: `GitHub has no release for ${tag} yet` };
  if (!res.ok) return { state: "http-error", reason: `GitHub answered ${res.status}` };
  let body: { draft?: unknown; assets?: unknown };
  try {
    body = (await res.json()) as { draft?: unknown; assets?: unknown };
  } catch {
    return { state: "http-error", reason: "GitHub answered with a body that is not JSON" };
  }
  if (body.draft !== true && Array.isArray(body.assets) && body.assets.length > 0) {
    return { state: "published" };
  }
  return { state: "not-yet", reason: `${tag} is on GitHub but its assets are not uploaded yet` };
}

/**
 * Wait until GitHub publishes `tag`. The first probe is immediate, so a repo
 * with no network falls back at once. Later probes back off to `maxDelayMs`
 * and stop at the timeout. An HTTP error (a rate limit, say) is not "no
 * network", so it never triggers the tag fallback, and no error after the first
 * look stops the wait, since the release may still be building.
 */
export async function waitForPublishedRelease(
  repository: string,
  tag: string,
  deps: ReleaseEmailDeps = {},
): Promise<PublishOutcome> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.publishTimeoutMs ?? DEFAULT_PUBLISH_TIMEOUT_MS;
  const maxDelayMs = deps.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const deadline = now() + timeoutMs;
  let delay = deps.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  let first = true;
  let lastReason = "";
  let lastProbe: "not-yet" | "http-error" | "unreachable" = "not-yet";
  for (;;) {
    const probe = await probeRelease(repository, tag, fetchImpl);
    if (probe.state === "published") return { state: "published" };
    if (first && probe.state === "unreachable" && !deps.waitOnInitialUnreachable) {
      return { state: "unavailable", reason: probe.reason };
    }
    first = false;
    lastReason = probe.reason;
    lastProbe = probe.state;
    const remaining = deadline - now();
    if (remaining <= 0) return { state: "timeout", reason: lastReason, probe: lastProbe };
    await sleep(Math.min(delay, remaining));
    delay = Math.min(delay * 2, maxDelayMs);
  }
}

// ---------------------------------------------------------------------------
// Record store
// ---------------------------------------------------------------------------

function logPath(config: RepoOSConfig): string {
  return join(config.root, config.cacheDir, RELEASE_EMAIL_LOG_FILE);
}

/**
 * Read the per-version email records. A malformed file throws rather than
 * reading as empty: an empty read would make an already-sent release look
 * unsent, and a cut would then mail the team twice.
 */
export function readReleaseEmailLog(config: RepoOSConfig): Record<string, ReleaseEmailRecord> {
  const path = logPath(config);
  if (!existsSync(path)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `Could not parse ${RELEASE_EMAIL_LOG_FILE}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${RELEASE_EMAIL_LOG_FILE} must be an object keyed by version.`);
  }
  return parsed as Record<string, ReleaseEmailRecord>;
}

/**
 * The record for `version`. A `pending` record with no waiter in this process
 * was left behind by a restart during the publish wait or mid-send. It can never finish, so
 * it reads as failed and offers Resend. The file is not rewritten here.
 */
export function getReleaseEmailRecord(
  config: RepoOSConfig,
  version: string,
): ReleaseEmailRecord | null {
  const record = readReleaseEmailLog(config)[version] ?? null;
  if (record?.status === "pending" && !inFlight.has(version)) {
    const orphaned: ReleaseEmailRecord = {
      ...record,
      status: "failed",
      reason:
        `The server restarted before the email for ${record.tag} finished. Resend to send the rest` +
        (record.sentTo.length
          ? ` — the rest only, since ${record.sentTo.length} already received it.`
          : record.when === "published"
            ? " — Resend checks GitHub first, so it will not announce a version that is not published yet."
            : "."),
    };
    // Put it on the bell too: an interrupted send needs a human just like a
    // failed one. The bell item is keyed by version, so this is idempotent.
    surfaceRecord(config, orphaned);
    return orphaned;
  }
  return record;
}

function writeRecord(config: RepoOSConfig, record: ReleaseEmailRecord): ReleaseEmailRecord {
  const log = readReleaseEmailLog(config);
  log[record.version] = record;
  const path = logPath(config);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(log, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
  return record;
}

function recordFor(
  config: RepoOSConfig,
  entry: ReleaseHistoryEntry,
  patch: Pick<ReleaseEmailRecord, "status" | "sentTo" | "reason">,
): ReleaseEmailRecord {
  const when = config.release?.email?.when ?? "published";
  const prior = readReleaseEmailLog(config)[entry.version];
  const record = writeRecord(config, {
    version: entry.version,
    tag: entry.tag,
    when,
    at: new Date().toISOString(),
    summary: currentSummary(prior?.summary, entry.notes),
    ...patch,
  });
  surfaceRecord(config, record);
  return record;
}

/**
 * Put a record on the bell: a failed send, or a skipped one caused by a missing
 * provider, needs a human. A sent record clears any earlier notice for it.
 */
function surfaceRecord(config: RepoOSConfig, record: ReleaseEmailRecord): void {
  if (record.status === "sent") {
    notifyAttentionReleaseEmailCleared(record.version);
  } else if (
    record.status === "failed" ||
    (record.status === "skipped" && !emailProviderConfigured(config))
  ) {
    notifyAttentionReleaseEmail(record);
  }
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/** The recipients who should get the release email now: configured minus already sent. */
function pendingRecipients(
  config: RepoOSConfig,
  email: ReleaseEmailConfig,
  sentTo: readonly string[],
): string[] {
  const unsubscribed = readUnsubscribeState(config).unsubscribed;
  return (email.to ?? []).filter(
    (address) => !sentTo.includes(address) && !unsubscribed.includes(address),
  );
}

/**
 * Send to every outstanding recipient, one message each, and record the
 * outcome. Partial success is recorded as failed with the accepted addresses,
 * so Resend only retries the rest.
 */
async function sendAndRecord(
  config: RepoOSConfig,
  entry: ReleaseHistoryEntry,
  context: ReleaseEmailContext,
  deps: ReleaseEmailDeps,
  /**
   * Caller-owned list of addresses already accepted. Accepted addresses are
   * pushed onto THIS array as they are sent, so a caller's catch block sees
   * every one, even when a later local write throws.
   */
  accepted: string[],
  note?: string,
): Promise<ReleaseEmailRecord> {
  const email = config.release?.email ?? {};
  const priorSummary = getReleaseEmailRecord(config, entry.version)?.summary;
  const stableContext = { ...context, summary: currentSummary(priorSummary, entry.notes) };
  const targets = pendingRecipients(config, email, accepted);
  if (targets.length === 0) {
    return recordFor(config, entry, {
      status: "sent",
      sentTo: [...accepted],
      reason: "Already sent to every recipient",
    });
  }
  const sentTo = accepted;
  const failures: string[] = [];
  for (const to of targets) {
    const origin = webOrigin(config, context.publicOrigin);
    const recipientContext = origin
      ? { ...stableContext, unsubscribeUrl: createReleaseUnsubscribeUrl(config, to, origin) }
      : stableContext;
    const message = renderReleaseEmail(config, entry, recipientContext);
    const result = await sendEmail(
      config,
      { to, subject: message.subject, html: message.html, text: message.text },
      deps.fetchImpl,
    );
    if (!result.ok) {
      failures.push(`${to}: ${result.reason}`);
      continue;
    }
    sentTo.push(to);
    // Persist each accepted address before the next send. A restart after this
    // point must not mail this recipient again.
    recordFor(config, entry, {
      status: "pending",
      sentTo: [...sentTo],
      reason: `Sent to ${sentTo.length} of ${email.to?.length ?? targets.length}; sending the rest`,
    });
  }
  if (failures.length === 0) {
    return recordFor(config, entry, { status: "sent", sentTo, reason: note });
  }
  return recordFor(config, entry, {
    status: "failed",
    sentTo,
    reason: `Sent to ${sentTo.length} of ${email.to?.length ?? targets.length}. ${failures.join("; ")}`,
  });
}

/**
 * The automatic path, called once a stable cut has pushed its tag. Resolves
 * with the record it wrote (or null when nothing was decided). It never
 * rejects into the release; callers may still `.catch` for belt and braces.
 */
export async function deliverCutReleaseEmail(
  config: RepoOSConfig,
  entry: ReleaseHistoryEntry,
  context: ReleaseEmailContext = {},
  deps: ReleaseEmailDeps = {},
): Promise<ReleaseEmailRecord | null> {
  const email = config.release?.email;
  if (!email?.enabled) return null;
  if (inFlight.has(entry.version)) return null;
  inFlight.add(entry.version);
  let existing: ReleaseEmailRecord | null = null;
  // Owned here so the catch below sees every address accepted so far.
  const accepted: string[] = [];
  try {
    existing = getReleaseEmailRecord(config, entry.version);
    accepted.push(...(existing?.sentTo ?? []));
    if (existing?.status === "sent") return existing;
    const recipients = email.to ?? [];
    if (recipients.length === 0) {
      return recordFor(config, entry, {
        status: "skipped",
        sentTo: [],
        reason: "No recipients are set in [release.email] to.",
      });
    }
    if (isPrereleaseVersion(entry.version) && !email.includePrereleases) {
      return recordFor(config, entry, {
        status: "skipped",
        sentTo: [],
        reason: "A prerelease: not emailed. Turn on Email prereleases to send these.",
      });
    }
    if (!emailProviderConfigured(config)) {
      return recordFor(config, entry, {
        status: "skipped",
        sentTo: [],
        reason:
          "No email provider is configured. Set [auth.emailProvider] first (see Authentication).",
      });
    }
    const sentTo = accepted;
    const repository = githubRepository(config);
    if ((email.when ?? "published") === "published" && repository) {
      recordFor(config, entry, {
        status: "pending",
        sentTo,
        reason: `Waiting for GitHub to publish ${entry.tag}`,
      });
      const outcome = await waitForPublishedRelease(repository, entry.tag, deps);
      if (outcome.state === "timeout") {
        // Only claim the release is missing when GitHub actually answered. An
        // error answer (a rate limit, an outage) means we could not check, and
        // saying "was not on GitHub" would blame the release for our blind spot.
        const detail =
          outcome.probe === "not-yet"
            ? `${entry.tag} was not on GitHub after an hour (${outcome.reason}). Resend once it is.`
            : `GitHub could not be checked for an hour (${outcome.reason}). Resend when it can be reached.`;
        return recordFor(config, entry, { status: "failed", sentTo, reason: detail });
      }
      if (outcome.state === "unavailable") {
        // No network: fall back to the tag, as documented. The record says so.
        return await sendAndRecord(
          config,
          entry,
          context,
          deps,
          sentTo,
          `Sent at the tag: GitHub could not be checked (${outcome.reason})`,
        );
      }
    }
    // `await`, so a throw inside the send is caught below and keeps the accepted list.
    return await sendAndRecord(config, entry, context, deps, sentTo);
  } catch (err) {
    console.error(
      `Release email for ${entry.tag} failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return recordFor(config, entry, {
      status: "failed",
      sentTo: [...accepted],
      reason: err instanceof Error ? err.message : String(err),
    });
  } finally {
    inFlight.delete(entry.version);
  }
}

/** Resume pending deliveries after startup, or surface why recovery cannot proceed. */
export async function resumePendingReleaseEmails(
  config: RepoOSConfig,
  deps: ReleaseEmailDeps = {},
): Promise<void> {
  let records: Record<string, ReleaseEmailRecord>;
  try {
    records = readReleaseEmailLog(config);
  } catch (err) {
    notifyAttentionReleaseEmail({
      version: "unknown",
      tag: "Release",
      reason: `Cannot recover release emails: ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }
  await Promise.all(
    Object.values(records)
      .filter((record) => record.status === "pending")
      .map(async (record) => {
        if (inFlight.has(record.version)) return;
        let entry: ReleaseHistoryEntry | null;
        try {
          entry = findHistoryEntry(config, record.version);
        } catch (err) {
          notifyAttentionReleaseEmail({
            version: record.version,
            tag: record.tag,
            reason: `Cannot recover release email: ${err instanceof Error ? err.message : String(err)}`,
          });
          return;
        }
        const reason = !entry
          ? "Release notes are missing; the email cannot resume automatically."
          : !config.release?.email?.enabled
            ? "Release emails are disabled; enable them and resend."
            : !(config.release.email.to ?? []).length
              ? "Release email recipients are missing; configure them and resend."
              : !emailProviderConfigured(config)
                ? "The email provider is not configured; configure it and resend."
                : record.when === "published" && !githubRepository(config)
                  ? "The GitHub repository is not configured; configure it and resend."
                  : null;
        if (reason || !entry) {
          const failed = writeRecord(config, {
            ...record,
            status: "failed",
            reason: reason ?? "Release notes are missing.",
            at: new Date().toISOString(),
          });
          surfaceRecord(config, failed);
          return;
        }
        // Honor the delivery policy recorded at the cut, even if settings changed.
        const recoveryConfig = {
          ...config,
          release: {
            ...config.release,
            email: { ...config.release!.email!, when: record.when, includePrereleases: true },
          },
        };
        try {
          await deliverCutReleaseEmail(
            recoveryConfig,
            entry,
            {},
            { ...deps, waitOnInitialUnreachable: record.when === "published" },
          );
        } catch (err) {
          notifyAttentionReleaseEmail({
            version: record.version,
            tag: record.tag,
            reason: `Cannot recover release email: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }),
  );
}

/** Number of release emails currently waiting or sending in this process. */
export function activeReleaseEmailCount(): number {
  return inFlight.size;
}

/** Start the automatic path after a cut without holding the release on it. */
export function startCutReleaseEmail(
  config: RepoOSConfig,
  entry: ReleaseHistoryEntry,
  context: ReleaseEmailContext = {},
  deps: ReleaseEmailDeps = {},
): void {
  void deliverCutReleaseEmail(config, entry, context, deps).catch((err) => {
    // Only reached when the record itself cannot be read or written (a corrupt
    // release-emails.json). The release is already out, so log it and raise the bell.
    const reason = err instanceof Error ? err.message : String(err);
    console.error(`Release email for ${entry.tag} could not be recorded: ${reason}`);
    notifyAttentionReleaseEmail({ version: entry.version, tag: entry.tag, reason });
  });
}

/**
 * The explicit Resend button: sends to every configured recipient who does
 * not have it yet. Ignores the prerelease toggle, since a human asked. Throws
 * with a reason the UI can show when it cannot start.
 *
 * A resend after a restart reads the orphaned `pending` record as `failed`,
 * which would otherwise send at once — before GitHub has published. When
 * `when` is `published` and a repository is set, one live probe gates the send
 * so a person cannot announce a version that is not downloadable yet. A probe
 * that cannot reach GitHub (no network) falls through, matching the automatic
 * path's tagged fallback; a probe that says "not yet" refuses the send.
 */
export async function resendReleaseEmail(
  config: RepoOSConfig,
  version: string,
  context: ReleaseEmailContext = {},
  deps: ReleaseEmailDeps = {},
): Promise<ReleaseEmailRecord> {
  const email = config.release?.email;
  if (!email?.enabled) throw new Error("Release emails are off. Turn them on in Settings first.");
  if (!emailProviderConfigured(config)) {
    throw new Error("No email provider is configured. Set [auth.emailProvider] first.");
  }
  const entry = findHistoryEntry(config, version);
  if (!entry) throw new Error(`No release notes are recorded for version ${version}.`);
  if (inFlight.has(version)) throw new Error(`An email for ${entry.tag} is already in progress.`);
  // Claim the version BEFORE the first await (the GitHub probe), so two
  // concurrent Resend requests cannot both pass the check and both send.
  inFlight.add(version);
  // Caller-owned list of accepted addresses: filled by sendAndRecord, read by
  // the catch below so a failed local write never loses an accepted recipient.
  const accepted: string[] = [];
  try {
    // Read inside the try: this can throw (a malformed log), and the finally
    // below must still release the claim.
    accepted.push(...(getReleaseEmailRecord(config, version)?.sentTo ?? []));
    const repository = githubRepository(config);
    if ((email.when ?? "published") === "published" && repository) {
      const probe = await probeRelease(repository, entry.tag, deps.fetchImpl ?? fetch);
      if (probe.state === "not-yet") {
        throw new ResendRefused(
          `GitHub does not have ${entry.tag} published yet (${probe.reason}). Send once it is, or set [release.email] when = "tagged".`,
        );
      }
      if (probe.state === "http-error") {
        // GitHub answered with an error, so we cannot tell whether the tag is
        // out. Say that, rather than claiming it is not published.
        throw new ResendRefused(
          `GitHub could not be checked (${probe.reason}). Send again shortly, or set [release.email] when = "tagged".`,
        );
      }
      // `published` and `unreachable` both proceed: unreachable is the same
      // no-network fallback the automatic path takes.
    }
    return await sendAndRecord(config, entry, context, deps, accepted);
  } catch (err) {
    // A refusal sent nothing, so it is returned as is. Anything else may have
    // accepted recipients before failing: persist them so the next Resend
    // does not mail them again.
    if (err instanceof ResendRefused) throw new Error(err.message);
    console.error(
      `Release email resend for ${entry.tag} failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return recordFor(config, entry, {
      status: "failed",
      sentTo: [...accepted],
      reason: err instanceof Error ? err.message : String(err),
    });
  } finally {
    inFlight.delete(version);
  }
}

/** Marks a Resend that was refused before anything was sent. */
class ResendRefused extends Error {}

export function findHistoryEntry(
  config: RepoOSConfig,
  version: string,
): ReleaseHistoryEntry | null {
  return readReleaseHistory(config.root).releases.find((r) => r.version === version) ?? null;
}

/** The rendered message for `version`, with no send: what the preview button shows. */
export function previewReleaseEmail(
  config: RepoOSConfig,
  version: string,
  context: ReleaseEmailContext = {},
): RenderedReleaseEmail & { recipients: string[] } {
  const entry = findHistoryEntry(config, version);
  if (!entry) throw new Error(`No release notes are recorded for version ${version}.`);
  return {
    ...renderReleaseEmail(config, entry, {
      ...context,
      summary: currentSummary(getReleaseEmailRecord(config, version)?.summary, entry.notes),
    }),
    recipients: config.release?.email?.to ?? [],
  };
}
