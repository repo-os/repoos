/**
 * RepoOS's rendered contrast audit (#0596).
 *
 * The static `theme-contrast` guard measures a handful of named token pairs
 * per theme scope, so it structurally cannot see a component that hard-codes
 * its own colors — the task drawer's Changes-tab file header shipped `#c9d1d9`
 * text on a `rgba(255,255,255,0.04)` header and went unnoticed until someone
 * looked at a light theme. This audit measures what actually renders:
 *
 *   for every `[check] themeScopes` scope (light and dark), open a fixed set
 *   of screens/states (board, drawer tabs, Agents, Settings, Context/Docs, the
 *   new-task drawer, toasts), walk every visible text node, read its computed
 *   `color`, composite translucent ancestor backgrounds down to the first
 *   opaque one, and fail anything under the WCAG floor — 4.5:1 for body text,
 *   3:1 for large text.
 *
 * Like `scripts/ui-smoke.mjs`, this is RepoOS's OWN script (the screen list is
 * this app's), run through the shared headless-WebKit harness in
 * `ui-harness.ts`, wired in as a raw `[[check.steps]]` command. It skips (0)
 * when Playwright/WebKit is missing, exactly like the smoke test.
 *
 * Exemptions are never scattered ignores: they live in `[[check.contrastExempts]]`
 * (selector + reason) or on the element as `data-contrast-ok` (which exempts
 * that element and its descendants).
 *
 * Screens whose background is an image/gradient are reported as *unchecked*
 * rather than judged — a ratio against an unknown pixel is a lie.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { c } from "../cli/colors.js";
import { findRepoRoot, loadConfig } from "../core/config.js";
import { makeTempDir } from "../core/temp-dir.js";
import type { CheckThemeScope } from "../core/types.js";
import { contrastRatio, luminance } from "./check.js";
import { localShotStore } from "../server/shots.js";

/** A 1x1 transparent PNG, base64-encoded — fixture shots the audit can caption. */
const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
import {
  startPreviewServer,
  launchWebkit,
  isPlaywrightUnavailable,
  teardownUiHarness,
  combineHarnessErrors,
  type SmokeBrowser,
  type SmokeContext,
  type SmokePage,
  waitForReady,
} from "./ui-harness.js";

// ── Theme scope → rendered attributes ───────────────────────────────────

/** What a `[[check.themeScopes]]` selector means as live DOM attributes. */
export interface ScopeAttributes {
  /** Value for `<html data-ui-theme>`; `classic` is this app's base theme. */
  uiTheme: string;
  /** Value for `<html data-theme>` (`dark` | `light`). */
  mode: string;
}

/**
 * Derive the `<html>` attributes a scope selector describes. The selector is
 * the vocabulary the static guard already declares (`:root`,
 * `:root[data-ui-theme="clear"][data-theme="light"]`), so the audit covers
 * exactly the scopes that guard checks — no second theme list to keep in sync.
 * Falls back to the scope name's `-dark`/`-light` suffix, then `dark`.
 */
export function scopeAttributes(scope: CheckThemeScope): ScopeAttributes {
  const ui = /\[data-ui-theme="([^"]*)"\]/.exec(scope.selector)?.[1];
  const mode = /\[data-theme="([^"]*)"\]/.exec(scope.selector)?.[1];
  const byName = /-light$/.test(scope.name)
    ? "light"
    : /-dark$/.test(scope.name)
      ? "dark"
      : undefined;
  return { uiTheme: ui ?? "classic", mode: mode ?? byName ?? "dark" };
}

/**
 * The in-page flip + settle barrier (#0617). Re-runs `apply()` on every
 * animation frame until the `<html>` attributes and the resolved `--txt-faint`
 * have been identical for two consecutive frames **and** no CSS transition is
 * still running — i.e. the app's async config load (if any) has finished and
 * style recalc has caught up. A late `applyTheme()` from the config store reads
 * `localStorage`, which this rewrites every frame, so it converges on the
 * requested scope instead of racing it.
 *
 * The transition check matters because `--txt-faint` is a custom property that
 * never itself transitions: the attributes can look settled in ~3 frames while
 * a 200ms `theme-anim` cross-fade is still mid-flight, so colors and
 * backgrounds could be sampled between themes (review of #0617). Bounded at 120
 * frames (~2s) so a genuinely broken theme cannot hang the audit; the caller
 * compares the result and warns on a mismatch rather than probing a half-flipped
 * page silently.
 */
export function settleScopeInPage(a: ScopeAttributes): Promise<{
  theme: string | null;
  uiTheme: string | null;
  txtFaint: string;
  pending: number;
}> {
  const apply = (): void => {
    try {
      localStorage.setItem("repoos.theme", a.mode);
      localStorage.setItem("repoos.uiTheme", a.uiTheme);
    } catch {
      /* storage unavailable: the attributes below still apply */
    }
    document.documentElement.dataset.theme = a.mode;
    document.documentElement.dataset.uiTheme = a.uiTheme;
  };
  apply();
  return new Promise((resolve) => {
    // CSS transitions are the only animation class that can leave a computed
    // color between themes, so count those specifically (a decorative infinite
    // animation must not stall the settle). `transitionProperty` is present only
    // on CSSTransition; guard for engines/test doubles without getAnimations.
    const runningTransitions = (): number => {
      const d = document as unknown as { getAnimations?: () => unknown[] };
      if (typeof d.getAnimations !== "function") return 0;
      try {
        return d.getAnimations().filter((an) => {
          const t = an as { playState?: string; transitionProperty?: unknown };
          return t.playState === "running" && typeof t.transitionProperty === "string";
        }).length;
      } catch {
        return 0;
      }
    };
    let prev = "";
    let stable = 0;
    let frames = 0;
    const tick = (): void => {
      frames++;
      apply();
      void document.documentElement.offsetHeight; // force style+layout
      const cs = getComputedStyle(document.documentElement);
      const cur =
        document.documentElement.dataset.theme +
        "/" +
        document.documentElement.dataset.uiTheme +
        "|" +
        cs.getPropertyValue("--txt-faint").trim();
      const pending = runningTransitions();
      if (cur === prev) stable++;
      else stable = 0;
      prev = cur;
      const ready = stable >= 2 && pending === 0;
      if (ready || frames >= 120) {
        resolve({
          theme: document.documentElement.dataset.theme ?? null,
          uiTheme: document.documentElement.dataset.uiTheme ?? null,
          txtFaint: cs.getPropertyValue("--txt-faint").trim(),
          pending,
        });
      } else {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });
}

/**
 * Whether a settled flip landed on the requested scope, or the warning text
 * when it did not. `pending` is the number of CSS transitions still running
 * when the settle bound was reached: those can leave rendered colors between
 * themes, so they are reported even though the attributes match. Pure so the
 * "never silently probe a half-flipped scope" contract is unit-testable
 * (#0617).
 */
export function scopeSettleWarning(
  scopeName: string,
  settled: { theme: string | null; uiTheme: string | null },
  attrs: ScopeAttributes,
  pending = 0,
): string | null {
  if (pending > 0) {
    return (
      `scope "${scopeName}" still had ${pending} CSS transition(s) running after ` +
      `settling — colors may be sampled mid-fade`
    );
  }
  if (settled.theme === attrs.mode && settled.uiTheme === attrs.uiTheme) return null;
  return (
    `scope "${scopeName}" did not settle — wanted data-theme="${attrs.mode}" ` +
    `data-ui-theme="${attrs.uiTheme}", got data-theme="${settled.theme}" ` +
    `data-ui-theme="${settled.uiTheme}"`
  );
}

// ── Color math (judged Node-side so it is unit-testable) ────────────────

export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

/**
 * Parse a computed CSS color. Handles hex (3/4/6/8), `rgb()`/`rgba()` in
 * legacy comma, space and slash syntaxes (with `%` channels), `transparent`,
 * and `color(srgb …)`. Returns null for color spaces this audit cannot
 * convert (oklab, display-p3, hsl-derived values) — the caller then reports
 * the sample as *unchecked* instead of guessing a ratio.
 */
export function parseCssColor(raw: string): RGBA | null {
  const s = raw.trim().toLowerCase();
  if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (s.startsWith("#")) {
    const h = s.slice(1);
    if (h.length === 3 || h.length === 4) {
      return parseCssColor(
        "#" +
          h
            .split("")
            .map((ch) => ch + ch)
            .join(""),
      );
    }
    if (h.length === 6 || h.length === 8) {
      const n = parseInt(h.slice(0, 6), 16);
      const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
      if (Number.isNaN(n)) return null;
      return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a };
    }
    return null;
  }
  const rgb = /^rgba?\(([^)]*)\)$/.exec(s);
  if (rgb) {
    const parts = rgb[1].split(/[,/\s]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const ch = (v: string): number =>
      v.endsWith("%") ? (parseFloat(v) / 100) * 255 : parseFloat(v);
    const a = parts.length > 3 ? ch(parts[3]) / 255 : 1;
    const out = { r: ch(parts[0]), g: ch(parts[1]), b: ch(parts[2]), a };
    return [out.r, out.g, out.b, out.a].every(Number.isFinite) ? out : null;
  }
  const srgb = /^color\(\s*srgb\s+([^)]*)\)$/.exec(s);
  if (srgb) {
    const parts = srgb[1].split(/[/\s]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const n = parts.map((v) => parseFloat(v));
    const a = parts.length > 3 ? n[3] : 1;
    const out = { r: n[0] * 255, g: n[1] * 255, b: n[2] * 255, a };
    return [out.r, out.g, out.b, out.a].every(Number.isFinite) ? out : null;
  }
  return null;
}

/** `src` painted over `dst` (both in the same coordinate space). */
function over(src: RGBA, dst: RGBA): RGBA {
  const a = src.a + dst.a * (1 - src.a);
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (src.r * src.a + dst.r * dst.a * (1 - src.a)) / a,
    g: (src.g * src.a + dst.g * dst.a * (1 - src.a)) / a,
    b: (src.b * src.a + dst.b * dst.a * (1 - src.a)) / a,
    a,
  };
}

/** The page canvas behind a still-translucent chain (UA default: white). */
const CANVAS: RGBA = { r: 255, g: 255, b: 255, a: 1 };

/**
 * The WCAG floor for one text run: 3:1 for large text (≥24px, or ≥18.66px
 * bold — 18pt/14pt), 4.5:1 for body text. This is the "large/UI text or body
 * text" split the audit reports each failure against.
 */
export function requiredRatio(fontSizePx: number, fontWeight: number): number {
  const large = fontSizePx >= 24 || (fontSizePx >= 18.66 && fontWeight >= 700);
  return large ? 3 : 4.5;
}

function toHex(c: RGBA): string {
  const h = (n: number): string =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

// ── The in-page probe ───────────────────────────────────────────────────
// Playwright serializes this FUNCTION SOURCE into the page, so it must stay
// completely self-contained: no imports, no module-scope helpers, no closure
// over outer variables. All judgment happens Node-side (unit-tested math).

export interface ProbeSample {
  /** Short selector chain for the text's element (for the failure report). */
  selector: string;
  /** First 60 chars of the text — enough to recognise, cheap to transport. */
  text: string;
  /** The element's computed `color`, verbatim. */
  fg: string;
  /**
   * Backdrop layers, TOPMOST first (text's own element → root): each entry is
   * a computed `background-color` or `background-image` value. Within one
   * element the image entry precedes its color (CSS paints image over color),
   * and the walk stops recording at the first opaque color — everything below
   * it is invisible to the text.
   */
  bgLayers: string[];
  /** True when a raster image (`url(…)`) sits behind the text — unjudgeable. */
  photoBackdrop: boolean;
  /** True when the element paints its background INTO the glyphs (logo text). */
  clipText: boolean;
  fontSize: number;
  fontWeight: number;
  /** Product of ancestor `opacity` values (1 when fully opaque). */
  opacity: number;
}

export interface ProbeArg {
  /** `[[check.contrastExempts]]` selectors; matching exempts the subtree. */
  exemptSelectors: string[];
  /**
   * The scope this probe is meant to read, re-asserted at the top of the walk
   * with a synchronous style flush (#0617). The Node-side flip is one evaluate
   * and the probe is another, so an async config-store `applyTheme` can land in
   * between and leave a half-flipped page; asserting here collapses the flip
   * and the reading into a single task with no interleaving.
   */
  scope?: ScopeAttributes;
}

export interface ProbeResult {
  samples: ProbeSample[];
  /** Visible text nodes seen (before dedupe/exemptions). */
  examined: number;
  /** Text nodes skipped because they or an ancestor are exempt. */
  exempted: number;
  /** Skipped as inactive UI (WCAG 1.4.3 exempts disabled components). */
  disabled: number;
  /** Skipped because they render with zero effective opacity. */
  invisible: number;
  /** How many roots were walked: open dialogs, or the whole body. */
  roots: number;
}

export function contrastProbe(arg: ProbeArg): ProbeResult {
  const samples: ProbeSample[] = [];
  const done = new Set<Element>();
  let examined = 0;
  let exempted = 0;
  let disabled = 0;
  let invisible = 0;

  // Re-assert the intended scope inside this same evaluate and force a style
  // flush, so the walk and the recalc cannot be split by an async config-store
  // apply that landed after the Node-side flip (#0617). Without this the probe
  // can sample the previous scope's text colour against the new scope's
  // background — a half-flipped pair the theme can never actually render.
  if (arg.scope) {
    try {
      localStorage.setItem("repoos.theme", arg.scope.mode);
      localStorage.setItem("repoos.uiTheme", arg.scope.uiTheme);
    } catch {
      /* storage unavailable: the attributes below still apply */
    }
    document.documentElement.dataset.theme = arg.scope.mode;
    document.documentElement.dataset.uiTheme = arg.scope.uiTheme;
    // A scope flip that landed while a `theme-anim` cross-fade was in flight
    // leaves computed colors between themes; finish every transition so the
    // walk reads the end state, then force style+layout. Reading a layout
    // property forces style+layout before any getComputedStyle below, so no
    // stale computed value survives the write.
    const d = document as unknown as { getAnimations?: () => unknown[] };
    if (typeof d.getAnimations === "function") {
      for (const an of d.getAnimations()) {
        const t = an as { transitionProperty?: unknown; finish?: () => void };
        if (typeof t.transitionProperty === "string" && typeof t.finish === "function") {
          try {
            t.finish();
          } catch {
            /* already finished/cancelled — nothing to snap */
          }
        }
      }
    }
    void document.documentElement.offsetHeight;
  }

  // When a dialog is open it owns the screen (the board behind a scrim would
  // otherwise be judged against colors the user cannot see). Each dialog state
  // is also audited on its own screen, so nothing loses coverage.
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
  const roots: Element[] = dialogs.length > 0 ? dialogs : [document.body];

  const shortSelector = (el: Element): string => {
    const seg = (e: Element): string => {
      const tag = e.tagName.toLowerCase();
      const id = e.id ? "#" + e.id : "";
      const cls = e.classList.length > 0 ? "." + Array.from(e.classList).slice(0, 2).join(".") : "";
      return tag + id + cls;
    };
    const parts = [seg(el)];
    let p = el.parentElement;
    for (let i = 0; i < 2 && p && p !== document.body && p !== document.documentElement; i++) {
      parts.unshift(seg(p));
      p = p.parentElement;
    }
    return parts.join(" > ");
  };

  const isExempt = (el: Element): boolean => {
    let n: Element | null = el;
    while (n) {
      if (n.hasAttribute("data-contrast-ok")) return true;
      for (const sel of arg.exemptSelectors) {
        try {
          if (n.matches(sel)) return true;
        } catch {
          // A bad selector in config must not abort the audit; it just
          // exempts nothing (config warnings surface elsewhere).
        }
      }
      n = n.parentElement;
    }
    return false;
  };

  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = (node.nodeValue ?? "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const el = node.parentElement;
      if (!el) continue;
      const tag = el.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TITLE") continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      examined++;
      // WCAG 1.4.3 exempts inactive components: a disabled button's dimmed
      // label is not a contrast defect (and this app's disabled state is a
      // deliberate `disabled:opacity-50`).
      if (el.matches(":disabled") || el.closest('[aria-disabled="true"], :disabled')) {
        disabled++;
        continue;
      }
      if (isExempt(el)) {
        exempted++;
        continue;
      }
      if (done.has(el)) continue;
      done.add(el);

      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") continue;

      const bgLayers: string[] = [];
      let photoBackdrop = false;
      let clipText = false;
      let opaque = false;
      let opacity = 1;
      let hidden = false;
      let n: Element | null = el;
      // Alpha of a computed background color — WebKit serializes color-mix()
      // as `color(srgb r g b / a)`, which a legacy rgba()-only match misses
      // and then wrongly reads as opaque (a=1), truncating the chain and
      // compositing the rest over white — phantom light backgrounds in dark
      // themes (#0596). Unknown formats read as NaN → keep walking; the
      // Node-side judge then reports them as unparsed rather than guessing.
      const alphaOf = (css: string): number => {
        if (css === "transparent") return 0;
        const rgb = /^rgba?\(([^)]*)\)$/.exec(css);
        if (rgb) {
          const p = rgb[1].split(/[,/\s]+/).filter(Boolean);
          return p.length > 3 ? parseFloat(p[3]) : 1;
        }
        const srgb = /^color\(\s*srgb\s+([^)]*)\)$/.exec(css);
        if (srgb) {
          const p = srgb[1].split(/[/\s]+/).filter(Boolean);
          return p.length > 3 ? parseFloat(p[3]) : 1;
        }
        return Number.NaN;
      };
      while (n) {
        const s = getComputedStyle(n);
        if (s.visibility === "hidden") {
          hidden = true;
          break;
        }
        const op = parseFloat(s.opacity);
        if (Number.isFinite(op)) opacity *= op;
        const inline = s as unknown as Record<string, string>;
        if (inline.backgroundClip === "text" || inline.webkitBackgroundClip === "text") {
          // Gradient text (the hypercolor wordmark): the "background" paints
          // INSIDE the glyphs, so no backdrop ratio means anything.
          clipText = true;
        }
        if (!opaque) {
          const img = s.backgroundImage;
          if (img && img !== "none") {
            bgLayers.push(img);
            if (/\burl\(|image-set\(|cross-fade\(|\belement\(/.test(img)) photoBackdrop = true;
          }
          const bg = s.backgroundColor;
          if (bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") {
            bgLayers.push(bg);
            const a = alphaOf(bg);
            // Opaque color: nothing beneath it reaches this text — but keep
            // walking for ancestor visibility/opacity above it.
            if (Number.isFinite(a) && a >= 1) opaque = true;
          }
        }
        n = n.parentElement;
      }
      if (hidden) continue;
      // Fully transparent text (a toast mid-entrance, an opacity-0 decoration)
      // renders nothing — measuring it would report fg == bg every time.
      if (opacity < 0.05) {
        invisible++;
        continue;
      }

      samples.push({
        selector: shortSelector(el),
        text: text.slice(0, 60),
        fg: cs.color,
        bgLayers,
        photoBackdrop,
        clipText,
        fontSize: parseFloat(cs.fontSize) || 0,
        fontWeight: parseInt(cs.fontWeight, 10) || 400,
        opacity: Number.isFinite(opacity) ? opacity : 1,
      });
    }
  }

  return { samples, examined, exempted, disabled, invisible, roots: roots.length };
}

// ── Judging a sample ────────────────────────────────────────────────────

export type JudgeKind = "pass" | "fail" | "unchecked";

export interface ContrastFinding {
  selector: string;
  text: string;
  /** Rendered foreground, after alpha compositing. */
  fg: string;
  /** Resolved background the text actually sits on. */
  bg: string;
  ratio: number;
  /** The WCAG floor this text had to clear. */
  need: number;
  fontSize: number;
}

export interface JudgeResult {
  kind: JudgeKind;
  /** Why the sample could not be judged (kind === "unchecked"). */
  reason?: string;
  finding?: ContrastFinding;
  /** True when a gradient sat behind the text (judged on its worst stop). */
  viaGradient?: boolean;
}

const COLOR_LITERAL_RE =
  /#[0-9a-fA-F]{3,8}(?![0-9a-fA-F\w])|rgba?\([^)]*\)|color\([^)]*\)|\btransparent\b/g;

function trimCss(v: string): string {
  return v.length > 60 ? v.slice(0, 60) + "…" : v;
}

/**
 * Split a computed `background-image` into its paint layers, topmost first —
 * one element may hold several comma-separated layers, and the first paints
 * over the rest.
 */
function imageLayers(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  // A computed `background-image` list can end in a literal `none` layer (this
  // app's `body` serializes as `…, none`) — a `none` layer paints nothing.
  return parts.filter((p) => p && p !== "none");
}

/** Every color stop a gradient literal exposes to a literal parse, in order. */
function extractStops(css: string): RGBA[] {
  const out: RGBA[] = [];
  for (const m of css.matchAll(COLOR_LITERAL_RE)) {
    const parsed = parseCssColor(m[0]);
    if (!parsed) return []; // one unreadable stop makes the layer unjudgeable
    out.push(parsed);
  }
  return out;
}

function dedupeRgba(list: RGBA[]): RGBA[] {
  const seen = new Set<string>();
  const out: RGBA[] = [];
  for (const c of list) {
    const key = `${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${Math.round(c.a * 1000)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

/**
 * Judge one probe sample: fold its backdrop layers bottom-up and measure the
 * worst resulting ratio against the WCAG floor.
 *
 * Gradients are judged on their **worst stop** — the same convention
 * `user-docs/check.md` documents for the static token guard — because a
 * gradient-backed element (this app's `body`, the task drawer) is the rule,
 * not the exception, and skipping those would blind the audit exactly where
 * the Changes-tab header bug lived. A raster `url(…)` backdrop stays
 * unchecked: no DOM value can say what pixel sits behind the text.
 */
export function judgeSample(s: ProbeSample): JudgeResult {
  if (s.photoBackdrop) return { kind: "unchecked", reason: "raster image behind text" };
  if (s.clipText) return { kind: "unchecked", reason: "background-clip: text (gradient logo)" };
  const fgRaw = parseCssColor(s.fg);
  if (!fgRaw) return { kind: "unchecked", reason: `unparsed text color "${trimCss(s.fg)}"` };

  const flat: string[] = [];
  for (const entry of s.bgLayers) flat.push(...imageLayers(entry));
  const viaGradient = flat.some((v) => /gradient\(/.test(v));

  // Fold the top→bottom list bottom-up: each entry paints ABOVE everything
  // folded so far, so a step composites the layer over the accumulated
  // candidate. A gradient branches (one candidate per stop); the worst
  // candidate decides the verdict.
  let candidates: RGBA[] = [{ r: 0, g: 0, b: 0, a: 0 }];
  for (let i = flat.length - 1; i >= 0; i--) {
    const v = flat[i];
    if (/gradient\(/.test(v)) {
      const stops = extractStops(v);
      if (stops.length === 0) {
        return { kind: "unchecked", reason: `unparsed gradient "${trimCss(v)}"` };
      }
      const next: RGBA[] = [];
      for (const cand of candidates) for (const stop of stops) next.push(over(stop, cand));
      candidates = dedupeRgba(next).slice(0, 48);
    } else {
      const c = parseCssColor(v);
      if (!c) return { kind: "unchecked", reason: `unparsed background "${trimCss(v)}"` };
      candidates = candidates.map((cand) => over(c, cand));
    }
  }
  const backgrounds = candidates.map((bg) => (bg.a < 1 ? over(bg, CANVAS) : bg));

  const fg = { ...fgRaw, a: fgRaw.a * (s.opacity < 1 ? s.opacity : 1) };
  const need = requiredRatio(s.fontSize, s.fontWeight);
  let worst: { ratio: number; bg: RGBA } | null = null;
  for (const bg of backgrounds) {
    const composited = over(fg, bg);
    const ratio = contrastRatio(luminance(composited), luminance(bg));
    if (!worst || ratio < worst.ratio) worst = { ratio, bg };
  }
  if (!worst) return { kind: "unchecked", reason: "no background could be resolved" };
  const finding: ContrastFinding = {
    selector: s.selector,
    text: s.text,
    fg: toHex(over(fg, worst.bg)),
    bg: toHex(worst.bg),
    ratio: worst.ratio,
    need,
    fontSize: s.fontSize,
  };
  const result: JudgeResult =
    worst.ratio < need ? { kind: "fail", finding } : { kind: "pass", finding };
  if (viaGradient) result.viaGradient = true;
  return result;
}

// ── Fixture ─────────────────────────────────────────────────────────────

/**
 * Two throwaway tasks so the board has cards and the drawer has content to
 * audit. `inbox`/`done` only: no active or review task means no job recovery
 * or preview auto-launch touches this fixture (same reasoning as the smoke
 * fixture in ui-smoke.ts). Task A is a `main` hotfix so the red badge, card
 * outline, drawer banner and Review-tab marker are contrast-gated too (#0644).
 */
const FIXTURE_TASK_A = `---
id: "0001"
title: "Fixture task for the rendered contrast audit"
type: feature
status: inbox
priority: p2
area: web
assigned_to: ai
created_by: human
branch: "main"
hotfix: true
hotfix_target: main
created_at: "2026-09-01T00:00:00Z"
updated_at: "2026-09-01T00:00:00Z"
---
## Problem

The contrast audit needs a real card on the board and a drawer with content
on every tab.

## Acceptance

- [ ] The drawer's Task, Changes, Tokens, Review and PM tabs all render.

## Activity

- 2026-09-01T00:00:00Z · created · human
`;

const FIXTURE_TASK_B = `---
id: "0002"
title: "Fixture task already done"
type chore
status: done
priority: p3
area: general
assigned_to: ai
created_by: human
branch: ""
created_at: "2026-09-02T00:00:00Z"
updated_at: "2026-09-02T00:00:00Z"
---
## Problem

A second column's worth of content so the board is not a single card.

## Activity

- 2026-09-02T00:00:00Z · created · human
`;

export function makeAuditFixture(): string {
  const root = makeTempDir("repoos-contrast-");
  mkdirSync(join(root, "work"), { recursive: true });
  // A declared dev target so the `/dev` screen (#0802) renders a real card —
  // its command, URL and chosen port are text the audit must gate in every
  // theme scope, not just the empty state.
  writeFileSync(
    join(root, "repoos.toml"),
    'theme = "dark"\nuiTheme = "classic"\n' +
      "\n[[dev.targets]]\n" +
      'name = "web"\n' +
      'kind = "server"\n' +
      'command = "bun run dev --port 5173"\n' +
      'url = "http://127.0.0.1:5173"\n' +
      'label = "Web app"\n',
  );
  writeFileSync(join(root, "work", "0001-fixture-task.md"), FIXTURE_TASK_A);
  writeFileSync(join(root, "work", "0002-fixture-done.md"), FIXTURE_TASK_B);
  // A real git repo with one uncommitted change, so the drawer's Changes tab
  // renders actual file rows (and their +/- backgrounds) instead of an empty
  // state — the Changes tab is exactly where the hard-coded header bug this
  // audit exists for lived (#0596).
  try {
    const git = (args: string[]): void => {
      execFileSync("git", args, { cwd: root, stdio: "ignore" });
    };
    git(["init", "-q", "-b", "main"]);
    git(["config", "user.email", "contrast-audit@repoos.test"]);
    git(["config", "user.name", "RepoOS contrast audit"]);
    git(["config", "commit.gpgsign", "false"]);
    writeFileSync(join(root, "README.md"), "fixture line one\n");
    git(["add", "."]);
    git(["commit", "-q", "-m", "fixture baseline"]);
    writeFileSync(join(root, "README.md"), "fixture line one\nfixture line two (the diff)\n");
  } catch {
    // git unavailable → the Changes tab shows its empty state; the audit still
    // runs, it just covers less of that screen.
  }
  // Captured preview shots for BOTH fixture tasks (#0603 review round 2): the
  // Changes tab then renders the real UI-changes list — one `.shot-row` per
  // shot (#0611), each a title plus `.shot-row-detail` lines carrying the
  // "why this shot exists" caption ("declared: …" / "auto: matched …") — so
  // shot text is contrast-gated like everything else on the screen.
  // (The 1x1 PNG keeps the fixture tiny; the audit reads text, not pixels.)
  try {
    const config = loadConfig(root);
    for (const taskId of ["0001", "0002"]) {
      localShotStore(config, taskId).save({
        target: "default",
        route: "/control",
        label: "Dashboard",
        provenance: "declared: Dashboard",
        data: PNG_1PX,
        mime: "image/png",
      });
      localShotStore(config, taskId).save({
        target: "default",
        route: "/",
        provenance: "auto: matched src/ui-app/**",
        data: PNG_1PX,
        mime: "image/png",
      });
    }
    // #0753: handoff verification evidence so the Changes tab renders the
    // per-shot check/cross verdict icon and the "Handoff checked …" status line
    // — both are real text/colour the audit must gate. One matching shot and
    // one checking shot with a failed step, plus a console/overflow issue so
    // the popover's content is present too.
    const shots = localShotStore(config, "0001");
    const first = shots.list()[0];
    const second = shots.list()[1];
    const savedUrls: string[] = [];
    if (first) savedUrls.push(first.url);
    if (second) savedUrls.push(second.url);
    const cacheDir = join(root, config.cacheDir || ".repoos", "ui-verification");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      join(cacheDir, "0001.json"),
      JSON.stringify({
        at: new Date().toISOString(),
        issues: [
          { kind: "console", message: "TypeError: fixture is undefined" },
          { kind: "overflow", message: "content wider than viewport", viewportWidth: 1280 },
        ],
        blankShots: [],
        captures: savedUrls.length,
        sourceIdentity: "fixture0001",
        evidenceDir: "work/.attachments/0001/shots",
        captureDetails: [
          {
            target: "default",
            route: "/control",
            label: "Dashboard",
            url: "http://127.0.0.1:0/control",
            finalRoute: "/control",
            routeMatched: true,
            assertions: [],
            assertionsPassed: 0,
            assertionsChecked: 0,
            ...(savedUrls[0] ? { shot: { name: "a", path: "", url: savedUrls[0] } } : {}),
          },
          {
            target: "default",
            route: "/",
            label: "Auto shot",
            url: "http://127.0.0.1:0/",
            finalRoute: "/",
            routeMatched: true,
            targetWarnings: ['click [data-test-id="fullscreen"]: Timeout 5000ms exceeded'],
            assertions: [],
            assertionsPassed: 0,
            assertionsChecked: 0,
            ...(savedUrls[1] ? { shot: { name: "b", path: "", url: savedUrls[1] } } : {}),
          },
        ],
      }),
    );
  } catch {
    // The shot/verification store is disk-only and cannot realistically fail
    // here; if it does, the Changes tab simply has less to audit.
  }
  return root;
}

// ── Screen states ───────────────────────────────────────────────────────

interface ScreenState {
  name: string;
  prepare: (page: SmokePage) => Promise<void>;
}

/** Navigate and wait for the SPA to render with its theme applied. */
async function gotoApp(page: SmokePage, url: string, path: string): Promise<void> {
  await page.goto(url + path, { waitUntil: "load", timeout: 20_000 });
  await waitForReady(
    page,
    "#app to render content",
    () => Boolean(document.querySelector("#app")?.textContent?.trim()),
    10_000,
  );
  // `data-ui-theme` is written ONLY by the config store's async `load()`
  // (index.html sets `data-theme` pre-paint but never the ui theme), so its
  // presence means the app's own theme application has finished. Without this
  // barrier the audit's flip can interleave with `load()` reading
  // localStorage twice — it once produced MIXED states (dark text on a light
  // card) and a dozen phantom failures that no run reproduced (#0596).
  await waitFor(page, () => document.documentElement.hasAttribute("data-ui-theme"), 5000);
  await page.waitForTimeout(100); // let anything queued behind load() settle
  await page.evaluate(() => {
    // Freeze transitions/animations: a color mid-transition is neither the
    // before nor the after state, and waiting it out on every scope flip
    // would dominate the audit's runtime. `transition: none` (not just a zero
    // duration) is deliberate: the app's `theme-anim` cross-fade is 200ms, and
    // a later scope flip inside that window could otherwise be sampled
    // mid-fade (#0617). `animation-duration: 0s` keeps animations painting
    // their final keyframe rather than reverting to the initial one.
    if (document.getElementById("contrast-audit-motion-fix")) return;
    const s = document.createElement("style");
    s.id = "contrast-audit-motion-fix";
    s.textContent =
      "*,*::before,*::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important}";
    document.head.appendChild(s);
  });
}

/** Best-effort wait; false means the expectation was not met (not fatal). */
async function waitFor(page: SmokePage, fn: () => unknown, timeout: number): Promise<boolean> {
  try {
    await page.waitForFunction(fn, undefined, { timeout });
    return true;
  } catch {
    return false;
  }
}

/** Click the drawer tab whose label starts with `label`. */
async function clickTab(page: SmokePage, label: string): Promise<void> {
  await page.evaluate((want: string) => {
    const btns = Array.from(document.querySelectorAll<HTMLElement>(".drawer-tabs .tab-btn"));
    const btn = btns.find((b) => (b.textContent ?? "").trim().startsWith(want));
    if (btn) btn.click();
  }, label);
  await page.waitForTimeout(350);
}

/**
 * Raise a toast by calling the app's own store — the toast panel is state
 * driven, so there is no stable DOM affordance that raises one on demand.
 * Returns false (and the caller skips the state) if the store cannot be
 * reached, e.g. after a refactor renames it.
 */
async function raiseToast(page: SmokePage): Promise<boolean> {
  return page.evaluate(() => {
    type PiniaLike = {
      _s?: Map<string, { pushToast?: (message: string, type?: string) => unknown }>;
    };
    const host = document.querySelector("#app") as unknown as {
      __vue_app__?: { config?: { globalProperties?: { $pinia?: PiniaLike } } };
    } | null;
    const repo = host?.__vue_app__?.config?.globalProperties?.$pinia?._s?.get("repo");
    if (!repo?.pushToast) return false;
    repo.pushToast("Contrast audit toast", "info");
    return true;
  });
}

function makeScreens(url: string): ScreenState[] {
  const openDrawer = async (page: SmokePage): Promise<void> => {
    await gotoApp(page, url, "/work");
    await waitFor(page, () => document.querySelectorAll(".task-card").length > 0, 4000);
    await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>(".task-card");
      if (card) card.click();
    });
    await waitFor(
      page,
      () => document.querySelectorAll('[role="dialog"] .drawer-tabs').length > 0,
      5000,
    );
  };
  return [
    { name: "dashboard", prepare: (p) => gotoApp(p, url, "/control") },
    {
      name: "board",
      prepare: async (p) => {
        await gotoApp(p, url, "/work");
        await waitFor(p, () => document.querySelectorAll(".task-card").length > 0, 4000);
      },
    },
    { name: "drawer-task", prepare: openDrawer },
    {
      name: "drawer-changes",
      prepare: async (p) => {
        await openDrawer(p);
        await clickTab(p, "Changes");
        // The fixture tasks carry captured shots (with provenance captions) so
        // the UI-changes rows' text is contrast-gated too; the drawer fetches
        // them asynchronously after the tab opens — wait for the fetch,
        // best-effort (no shots → no rows to audit, same coverage as before
        // #0603). `.shot-row` is the row itself (#0611), not one of its
        // optional detail lines: a shot with no selector/steps still gates its
        // title, which is the text a reviewer is guaranteed to read.
        await waitFor(p, () => document.querySelectorAll(".shot-row").length > 0, 3000);
      },
    },
    {
      name: "drawer-changes-code",
      prepare: async (p) => {
        await openDrawer(p);
        await clickTab(p, "Changes");
        // The fixture tasks carry shots, so UI changes is the default sub-tab
        // (#0773). Click Code so the diff header and file rows — the surface
        // the original hard-coded-color regression lived on — keep their
        // contrast coverage now that the two panes are no longer both visible.
        await p.evaluate(() => {
          document.querySelector<HTMLElement>('[data-test-id="changes-tab-code"]')?.click();
        });
        await waitFor(p, () => document.querySelectorAll(".diff-file-list").length > 0, 3000);
      },
    },
    {
      name: "drawer-tokens",
      prepare: async (p) => {
        await openDrawer(p);
        await clickTab(p, "Tokens");
      },
    },
    {
      name: "drawer-review",
      prepare: async (p) => {
        await openDrawer(p);
        await clickTab(p, "Review");
      },
    },
    {
      name: "drawer-pm",
      prepare: async (p) => {
        await openDrawer(p);
        await clickTab(p, "PM");
      },
    },
    { name: "agents", prepare: (p) => gotoApp(p, url, "/agents") },
    { name: "settings", prepare: (p) => gotoApp(p, url, "/settings") },
    { name: "checks", prepare: (p) => gotoApp(p, url, "/checks") },
    // Keep the release and deployment surfaces in rendered contrast coverage;
    // both pages gained substantial status and action UI beyond the original
    // main-page set.
    { name: "releases", prepare: (p) => gotoApp(p, url, "/releases") },
    { name: "deployments", prepare: (p) => gotoApp(p, url, "/deployments") },
    // The Dev page (#0802): the declared target's command, real URL and chosen
    // port are text that must meet the floor in every theme scope.
    { name: "dev", prepare: (p) => gotoApp(p, url, "/dev") },
    {
      name: "context-docs",
      prepare: async (p) => {
        await gotoApp(p, url, "/repo");
        // Context has Docs/Skills/Discover/History tabs; Docs is the default,
        // but click it so the audit doesn't silently sit on another tab.
        await p.evaluate(() => {
          const tabs = Array.from(document.querySelectorAll<HTMLElement>("[role=tab], .tab-btn"));
          const docs = tabs.find((t) => (t.textContent ?? "").trim().startsWith("Docs"));
          if (docs) docs.click();
        });
        await p.waitForTimeout(250);
      },
    },
    {
      name: "new-task-drawer",
      prepare: async (p) => {
        await gotoApp(p, url, "/work");
        await waitFor(p, () => document.querySelectorAll(".new-btn").length > 0, 4000);
        await p.evaluate(() => {
          const btn = document.querySelector<HTMLElement>(".new-btn");
          if (btn) btn.click();
        });
        await waitFor(p, () => document.querySelectorAll('[role="dialog"]').length > 0, 5000);
      },
    },
    {
      name: "toast",
      prepare: async (p) => {
        await gotoApp(p, url, "/work");
        const raised = await raiseToast(p);
        if (!raised) throw new Error("toast store unreachable");
        const ok = await waitFor(
          p,
          () => document.querySelectorAll(".toast-item").length > 0,
          3000,
        );
        if (!ok) throw new Error("toast did not render");
      },
    },
  ];
}

// ── Report ──────────────────────────────────────────────────────────────

interface FailureRow extends ContrastFinding {
  scope: string;
  screen: string;
}

interface AuditStats {
  examined: number;
  exempted: number;
  disabled: number;
  invisible: number;
  unchecked: Map<string, number>;
  /** Samples whose backdrop included a gradient (judged on the worst stop). */
  gradientJudged: number;
  screens: number;
  scopes: number;
}

/** Count WCAG failures in a probe result (Node-side, unit-tested judge). */
export function countProbeFailures(probe: ProbeResult): number {
  let n = 0;
  for (const sample of probe.samples) {
    const verdict = judgeSample(sample);
    if (verdict.kind === "fail") n++;
  }
  return n;
}

export function absorbProbeResult(
  rows: Map<string, FailureRow>,
  stats: AuditStats,
  scopeName: string,
  screenName: string,
  probe: ProbeResult,
): void {
  stats.examined += probe.examined;
  stats.exempted += probe.exempted;
  stats.disabled += probe.disabled;
  stats.invisible += probe.invisible;
  for (const sample of probe.samples) {
    const verdict = judgeSample(sample);
    if (verdict.viaGradient) stats.gradientJudged++;
    if (verdict.kind === "unchecked") {
      const reason = verdict.reason ?? "unknown";
      stats.unchecked.set(reason, (stats.unchecked.get(reason) ?? 0) + 1);
    } else if (verdict.kind === "fail" && verdict.finding) {
      addFailure(rows, scopeName, screenName, verdict.finding);
    }
  }
}

function addFailure(
  rows: Map<string, FailureRow>,
  scope: string,
  screen: string,
  f: ContrastFinding,
): void {
  const key = `${scope}|${f.selector}|${f.fg}|${f.bg}|${f.ratio.toFixed(2)}`;
  const existing = rows.get(key);
  if (existing) {
    existing.screen += `, ${screen}`;
    return;
  }
  rows.set(key, { ...f, scope, screen });
}

function printReport(rows: Map<string, FailureRow>, stats: AuditStats, warnings: string[]): void {
  console.log(
    c.dim(
      `  · ${stats.scopes} theme scope(s) × ${stats.screens} screen state(s) · ` +
        `${stats.examined} visible text run(s) examined`,
    ),
  );
  if (stats.exempted > 0) {
    console.log(
      c.dim(`  · ${stats.exempted} text run(s) exempt (contrastExempts / data-contrast-ok)`),
    );
  }
  if (stats.disabled > 0 || stats.invisible > 0) {
    console.log(
      c.dim(
        `  · ${stats.disabled} disabled-component run(s) + ${stats.invisible} invisible run(s) skipped (WCAG-exempt)`,
      ),
    );
  }
  if (stats.gradientJudged > 0) {
    console.log(
      c.dim(`  · ${stats.gradientJudged} text run(s) judged against a gradient's worst stop`),
    );
  }
  if (stats.unchecked.size > 0) {
    const parts = [...stats.unchecked.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([reason, n]) => `${reason} (${n})`);
    const total = [...stats.unchecked.values()].reduce((a, b) => a + b, 0);
    console.log(c.dim(`  · ${total} text run(s) unchecked: ${parts.join(", ")}`));
  }
  for (const w of warnings) console.log(c.yellow(`  ⚠ ${w}`));
  if (rows.size === 0) {
    console.log(c.green("  ✔ no text below the WCAG floor in any theme scope"));
    return;
  }

  const byScope = new Map<string, FailureRow[]>();
  for (const row of rows.values()) {
    const list = byScope.get(row.scope) ?? [];
    list.push(row);
    byScope.set(row.scope, list);
  }
  console.log(
    c.red(
      `  ✗ ${rows.size} text/background pair(s) below the WCAG floor across ${byScope.size} scope(s):`,
    ),
  );
  for (const [scope, list] of byScope) {
    list.sort((a, b) => a.ratio - b.ratio);
    console.log(c.bold(c.red(`\n  ${scope} (${list.length}):`)));
    for (const r of list) {
      console.log(
        `    · ${r.selector} — ${r.fg} on ${r.bg} = ${r.ratio.toFixed(2)} ` +
          `(need ≥${r.need}, ${Math.round(r.fontSize)}px) [${r.screen}] "${r.text}"`,
      );
    }
  }
  console.log(
    c.dim(
      "\n    Fix: use the theme token for the color, or — if the block is intentionally " +
        "off-contrast — add it to [[check.contrastExempts]] (selector + reason) in repoos.toml " +
        "or mark the element data-contrast-ok.",
    ),
  );
}

// ── Orchestration ───────────────────────────────────────────────────────

async function runAudit(): Promise<{
  rows: Map<string, FailureRow>;
  stats: AuditStats;
  warnings: string[];
}> {
  const repoRoot = findRepoRoot();
  const cfg = loadConfig(repoRoot);
  const scopes = cfg.check?.themeScopes ?? [];
  const exemptSelectors = (cfg.check?.contrastExempts ?? []).map((e) => e.selector);

  const fixture = makeAuditFixture();
  let server: Awaited<ReturnType<typeof startPreviewServer>> | undefined;
  let browser: SmokeBrowser | undefined;
  let context: SmokeContext | undefined;
  const warnings: string[] = [];
  const rows = new Map<string, FailureRow>();
  const stats: AuditStats = {
    examined: 0,
    exempted: 0,
    disabled: 0,
    invisible: 0,
    unchecked: new Map(),
    gradientJudged: 0,
    screens: 0,
    scopes: scopes.length,
  };

  // The body failure (if any) is held here rather than thrown from the try, so
  // the finally below can always run the full teardown and then combine both
  // failures instead of one masking the other (#0859). The wrapper object keeps
  // a thrown `undefined`/`null` from looking like success.
  let primaryError: { error: unknown } | undefined;
  try {
    server = await startPreviewServer(fixture);
    browser = await launchWebkit({
      repoRoot,
      onQueueLine: (line) => console.log(c.dim(`  ${line}`)),
    });
    context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    const screens = makeScreens(server.url);
    for (const screen of screens) {
      try {
        await screen.prepare(page);
      } catch (err) {
        warnings.push(`screen "${screen.name}" unavailable — ${(err as Error).message}`);
        continue;
      }
      stats.screens++;
      for (const scope of scopes) {
        const attrs = scopeAttributes(scope);
        // Flip <html> to this scope and wait for the app + style recalc to
        // settle before probing. Writing localStorage too means a late async
        // config load re-applies OUR scope instead of racing it — both paths
        // converge. The probe re-asserts the scope inside its own evaluate as
        // well, closing the round-trip window entirely (#0617).
        const probeScope = async (): Promise<{
          warn: string | null;
          probe: ProbeResult;
          failures: number;
        }> => {
          const settled = await page.evaluate(settleScopeInPage, attrs);
          const warn = scopeSettleWarning(scope.name, settled, attrs, settled.pending);
          const probe = await page.evaluate(contrastProbe, { exemptSelectors, scope: attrs });
          return { warn, probe, failures: countProbeFailures(probe) };
        };
        let run = await probeScope();
        if (run.warn) warnings.push(run.warn);
        // One settle+probe retry when the first pass fails — handoff finalization
        // can hit a single half-flipped frame (#0617) that no isolated run reproduces.
        if (run.failures > 0) {
          const retry = await probeScope();
          if (retry.warn) warnings.push(`${retry.warn} (contrast retry)`);
          if (retry.failures < run.failures) {
            warnings.push(
              `scope "${scope.name}" on "${screen.name}": contrast retry cleared ` +
                `${run.failures - retry.failures} phantom failure(s)`,
            );
          }
          run = retry.failures <= run.failures ? retry : run;
        }
        absorbProbeResult(rows, stats, scope.name, screen.name, run.probe);
      }
    }
  } catch (err) {
    primaryError = { error: err };
  } finally {
    try {
      await teardownUiHarness({
        context,
        browser,
        server,
        // Await every close BEFORE deleting the root: dev-target state
        // persistence can recreate `.repoos/`, and a throwing browser close
        // must not skip the server close. See #0858, #0859.
        removeFixture: () => rmSync(fixture, { recursive: true, force: true }),
      });
    } catch (teardownErr) {
      primaryError = primaryError
        ? { error: combineHarnessErrors(primaryError.error, teardownErr) }
        : { error: teardownErr };
    }
  }
  if (primaryError) throw primaryError.error;

  return { rows, stats, warnings };
}

/**
 * Run the audit with the same outcome contract as `cmdUISmoke`: pass → 0,
 * Playwright/WebKit unavailable → skip (0), no `[check] themeScopes` → skip
 * (0), failures → 1. Returns the exit code for the caller (the launcher
 * script, or a future in-process caller) to use.
 */
export async function cmdContrastAudit(): Promise<number> {
  const started = Date.now();
  try {
    const cfg = loadConfig(findRepoRoot());
    if (!cfg.check?.themeScopes?.length) {
      console.log(c.dim("  · no [check] themeScopes configured — rendered contrast audit skipped"));
      return 0;
    }
    const { rows, stats, warnings } = await runAudit();
    printReport(rows, stats, warnings);
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    if (rows.size > 0) {
      console.log(c.red(`  ✗ rendered contrast audit failed (${secs}s)`));
      return 1;
    }
    console.log(c.green(`  ✔ rendered contrast audit passed (${secs}s)`));
    return 0;
  } catch (e: unknown) {
    const msg = (e as Error).message ?? String(e);
    if (isPlaywrightUnavailable(msg)) {
      console.log(c.dim("  · Playwright not available — rendered contrast audit skipped"));
      console.log(
        c.dim("    Install: bun add -d @playwright/test && bunx playwright install webkit"),
      );
      return 0;
    }
    console.log(c.red("  ✗ rendered contrast audit errored: " + msg.split("\n")[0]));
    if (msg.includes("\n")) console.log(c.dim(msg));
    return 1;
  }
}
