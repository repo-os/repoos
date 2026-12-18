/**
 * Shared headless-UI setup for the built app's ephemeral HTTP server and a
 * WebKit browser against it. This is used by `repoos check`'s UI gate so the
 * smoke test reuses one launch implementation instead of hand-rolling another
 * copy in a different flow.
 */
import { createRequire } from "node:module";
import type { ServeOptions } from "../server/server.js";
import { findRepoRoot, loadConfig } from "../core/config.js";
import { acquirePlaywrightSlot } from "../core/local-gates.js";

export interface PreviewServer {
  close: () => Promise<void>;
  url: string;
}

/** Structural subset of the Playwright WebKit API both callers use. */
export interface SmokeConsoleMessage {
  type(): string;
  text(): string;
  /** Where the console message originated — used to key resource errors to
   * the URL that failed, so known-benign 404s can be tolerated per-URL. */
  location(): { url: string };
}
export interface SmokeResponse {
  status(): number;
  url(): string;
}
/**
 * What an intercepted request can do before fulfilling (#1226): `abort`
 * simulates a dead network, `fetch` + `fulfill({ response })` passes the real
 * response through after a delay (slow-network). Structural only — the real
 * Playwright `Route` satisfies both.
 */
export interface SmokeRoute {
  /** The intercepted request (URL, method, post data) — used to branch handlers. */
  request(): { url(): string; method(): string };
  fetch(): Promise<{
    status(): number;
    body(): Promise<Buffer | string>;
    json(): Promise<unknown>;
  }>;
  abort(): Promise<void>;
  fulfill(
    options:
      | { status: number; contentType: string; body: string }
      | {
          response: {
            status(): number;
            body(): Promise<Buffer | string>;
            json(): Promise<unknown>;
          };
        },
  ): Promise<void>;
}
export interface SmokePage {
  on(event: "console", handler: (msg: SmokeConsoleMessage) => void): void;
  on(event: "pageerror", handler: (err: Error) => void): void;
  on(event: "response", handler: (res: SmokeResponse) => void): void;
  /** Remove a previously-registered interception (offline → recovery). */
  unroute(url: string, handler?: unknown): Promise<void>;
  route(url: string, handler: (route: SmokeRoute) => Promise<void>): Promise<void>;
  close(): Promise<void>;
  goto(url: string, options: { waitUntil: string; timeout: number }): Promise<unknown>;
  title(): Promise<string>;
  /**
   * Run `fn` in the page. Playwright serializes the function itself, so `fn`
   * must be self-contained (no module-scope references) — that is exactly how
   * the contrast audit ships its in-page probe (#0596).
   */
  evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R>;
  $(selector: string): Promise<unknown>;
  setViewportSize(viewport: { width: number; height: number }): Promise<void>;
  /**
   * Playwright's signature is `(fn, arg, options)`: the timeout is the THIRD
   * parameter. Passing `{ timeout }` second sets the page-function argument and
   * silently leaves the 30 s default (#1332), so `arg` is typed `undefined`.
   */
  waitForFunction(
    fn: () => unknown,
    arg: undefined,
    options?: { timeout?: number; polling?: number | "raf" },
  ): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  /**
   * Real pointer click: unlike `el.click()` in evaluate, the browser runs the
   * focus-on-click default action, which is the whole point of the #0638
   * smoke flow (a teleported input must hold focus after a real click).
   */
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  /** Programmatic focus — still dispatches focusin/focusout normally. */
  focus(selector: string, options?: { timeout?: number }): Promise<void>;
  keyboard: {
    type(text: string): Promise<void>;
    press(key: string): Promise<void>;
  };
  route(url: string, handler: (route: SmokeRoute) => Promise<void>): Promise<void>;
  close(): Promise<void>;
}
export interface SmokeBrowser {
  newPage(): Promise<SmokePage>;
  newPage(options: { viewport: { width: number; height: number } }): Promise<SmokePage>;
  newContext(options: { serviceWorkers: "allow" | "block" }): Promise<SmokeContext>;
  close(): Promise<void>;
}
export interface SmokeContext {
  newPage(): Promise<SmokePage>;
  close(): Promise<void>;
}
export interface SmokePlaywright {
  webkit: {
    launch(options: { headless: boolean }): Promise<SmokeBrowser>;
  };
}

/**
 * Start the built UI's server on an ephemeral port so the gate works even when
 * a `repoos serve` instance is already running on the default port. `root` is
 * optional — both callers pass a throwaway fixture root for determinism: the
 * smoke test (check.ts) boots against a bare empty work/ + minimal repoos.toml
 * so it never touches the live board's jobs or preview auto-launch (#0260),
 * and the screenshot script serves a fixture copy.
 */
export async function startPreviewServer(root?: string): Promise<PreviewServer> {
  const { startServer } = await import("../server/server.js");
  // disableAuth: the smoke gate tests generic rendering (title, board,
  // buttons), not auth flows — a project with [auth] enabled must not make
  // `repoos check` itself unable to reach the dashboard.
  //
  // previewOverrides: this is the UI-test preview path, so it resolves the same
  // preview-only `[preview.*]` overlay a managed preview applies (#0464). The
  // smoke test's throwaway fixture declares no overlay, so this is normally a
  // no-op; it matters when the harness serves a real root.
  const opts: ServeOptions = {
    host: "127.0.0.1",
    port: 0,
    disableAuth: true,
    previewOverrides: true,
  };
  if (root !== undefined) opts.root = root;
  return startServer(opts);
}

/**
 * Resolve `@playwright/test` and launch headless WebKit. Throws a descriptive
 * error when the package isn't installed so callers can report it as a
 * graceful skip rather than a gate failure.
 */
export interface LaunchWebkitOptions {
  /** Repo root for cross-process Playwright slot (#0836). Omit in tests that mock launch. */
  repoRoot?: string;
  onQueueLine?: (line: string) => void;
  /** Injectable structural API for testing launch and teardown failures. */
  playwright?: SmokePlaywright;
}

export async function launchWebkit(opts: LaunchWebkitOptions = {}): Promise<SmokeBrowser> {
  let releaseSlot: (() => void) | undefined;
  if (opts.repoRoot) {
    const cfg = loadConfig(opts.repoRoot);
    releaseSlot = await acquirePlaywrightSlot(opts.repoRoot, cfg, process.env, opts.onQueueLine);
  }
  // @playwright/test is a CJS package. Bun's ESM `import()` of it resolves the
  // named browser exports to `undefined` (root cause of #0200), so load it via
  // createRequire, which handles the CJS interop under both Bun and Node.
  // Types are structural (Smoke*) rather than `typeof import("@playwright/test")`
  // so `tsc` compiles even when the package is absent — the build must not fail
  // before the "not installed" skip can run.
  const require = createRequire(import.meta.url);
  let playwright = opts.playwright;
  if (!playwright) {
    try {
      playwright = require("@playwright/test");
    } catch {
      releaseSlot?.();
      throw new Error("Cannot find module @playwright/test (not installed)");
    }
  }
  const activePlaywright = playwright as SmokePlaywright;
  let browser: SmokeBrowser;
  try {
    browser = await activePlaywright.webkit.launch({ headless: true });
  } catch (err) {
    releaseSlot?.();
    throw err;
  }
  if (releaseSlot) {
    const origClose = browser.close.bind(browser);
    browser.close = async () => {
      try {
        await origClose();
      } finally {
        releaseSlot!();
      }
    };
  }
  return browser;
}

/**
 * A missing @playwright/test install or WebKit binary — a skip, not a failure.
 * Shared by both Playwright callers (ui-smoke, the contrast audit #0596) so a
 * machine without a browser reports the same way from either gate step.
 */
export function isPlaywrightUnavailable(msg: string): boolean {
  return (
    msg.includes("Cannot find module") ||
    msg.includes("not installed") ||
    msg.includes("Executable doesn't exist")
  );
}

/** Anything the UI harnesses close during teardown. */
export interface HarnessCloser {
  close(): Promise<void>;
}

export interface HarnessTeardownOptions {
  context?: HarnessCloser;
  browser?: HarnessCloser;
  server?: HarnessCloser;
  /** Remove the throwaway fixture dir. Always runs, after every close attempt. */
  removeFixture: () => void;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Tear down a UI harness without letting one failing close hide the others
 * (#0859). Before this, a throwing `context.close()` / `browser.close()` skipped
 * `server.close()` entirely, leaving the fixture's server alive (its `port === 0`
 * root-reaper fires asynchronously) even though the fixture directory was
 * deleted. All three closes are attempted in order (context, then browser, then
 * server — closing a Playwright browser before its context reports the context
 * as already closed), the fixture is removed only after every close has
 * settled, and every failure is reported together.
 */
export async function teardownUiHarness(opts: HarnessTeardownOptions): Promise<void> {
  const attempts: { label: string; close: () => Promise<void> }[] = [];
  if (opts.context) attempts.push({ label: "context.close()", close: () => opts.context!.close() });
  if (opts.browser) attempts.push({ label: "browser.close()", close: () => opts.browser!.close() });
  if (opts.server) attempts.push({ label: "server.close()", close: () => opts.server!.close() });

  const problems: string[] = [];
  for (const attempt of attempts) {
    try {
      await attempt.close();
    } catch (err) {
      problems.push(`${attempt.label} failed: ${errorMessage(err)}`);
    }
  }
  try {
    opts.removeFixture();
  } catch (err) {
    problems.push(`fixture cleanup failed: ${errorMessage(err)}`);
  }
  if (problems.length > 0) throw new Error(`UI harness teardown failed: ${problems.join("; ")}`);
}

/**
 * Fold a teardown failure into a body failure without losing either (#0859).
 * The selected error keeps the body's message first, because that is the real
 * result the harness is reporting; the teardown failure follows.
 */
export function combineHarnessErrors(primary: unknown, teardown: unknown): Error {
  return new Error(`${errorMessage(primary)}; teardown also failed: ${errorMessage(teardown)}`, {
    cause: [primary, teardown],
  });
}

/**
 * Page errors are read through a getter, not a snapshot: a wait can run for
 * minutes, and the errors that explain the timeout usually arrive *during* it.
 * Evaluating the array at call time would report only pre-wait errors (#1332).
 */
function formatPageErrors(getErrors: () => readonly string[]): string {
  let errors: readonly string[];
  try {
    errors = getErrors();
  } catch (err) {
    return `\n  page console errors: (unavailable: ${errorMessage(err)})`;
  }
  return errors.length
    ? `\n  page console errors:\n${errors.map((e) => `    - ${e}`).join("\n")}`
    : "\n  page console errors: (none)";
}

/**
 * What the page looked like when a wait gave up. Read at timeout, same as
 * console errors, so a miss names the board-settled hook and how many cards
 * were actually painted (#1332).
 */
async function formatPageState(page: SmokePage): Promise<string> {
  try {
    const snap = await page.evaluate(() => {
      const work = document.querySelector(".work-page");
      const loadError = document.querySelector("[data-testid='work-load-error']");
      return {
        href: location.href,
        boardSettled: work?.getAttribute("data-board-settled") ?? null,
        boardError: work?.getAttribute("data-board-error") ?? null,
        loadError: loadError?.textContent?.replace(/\s+/g, " ").trim().slice(0, 300) ?? null,
        taskCards: document.querySelectorAll(".task-card").length,
        loadingShell: document.querySelector(".main-route.page-loading") !== null,
      };
    });
    return `\n  page state: ${JSON.stringify(snap)}`;
  } catch (err) {
    return `\n  page state: (unavailable: ${errorMessage(err)})`;
  }
}

/**
 * Wait for a concrete readiness condition in the page. On timeout the error
 * names what was missing and lists the console/page errors seen by then, so a
 * loaded-machine failure is diagnosable (#1332). `pageErrors` is a getter so
 * errors emitted during the wait are included. Always passes the timeout in
 * Playwright's third `options` slot.
 *
 * Poll on a timer, never `requestAnimationFrame`. WebKit stops firing frames
 * once a headless page is idle, so an rAF poll can sit on a painted card for
 * the whole timeout (seen on the thinkpad gate, fixture card 9001).
 */
export async function waitForReady(
  page: SmokePage,
  what: string,
  fn: () => unknown,
  timeout: number,
  pageErrors: () => readonly string[] = () => [],
  polling = 100,
): Promise<void> {
  try {
    await page.waitForFunction(fn, undefined, { timeout, polling });
  } catch (err) {
    const reason = err instanceof Error ? err.message.split("\n")[0] : String(err);
    const errors = formatPageErrors(pageErrors);
    const state = await formatPageState(page);
    throw new Error(
      `Timed out after ${timeout}ms waiting for ${what} (${reason})${errors}${state}`,
    );
  }
}

/**
 * Real pointer click with an explicit bound (Playwright waits for the target to
 * be visible, enabled and stable within it). A timeout names the element and prints the page errors
 * instead of Playwright's anonymous 30 s ceiling (#1332). `pageErrors` is a
 * getter so errors emitted while the click waits are included.
 */
export async function clickWhenReady(
  page: SmokePage,
  what: string,
  selector: string,
  pageErrors: () => readonly string[] = () => [],
  timeout = 20_000,
): Promise<void> {
  try {
    await page.click(selector, { timeout });
  } catch (err) {
    const reason = err instanceof Error ? err.message.split("\n")[0] : String(err);
    const errors = formatPageErrors(pageErrors);
    const state = await formatPageState(page);
    throw new Error(
      `Timed out after ${timeout}ms clicking ${what} [${selector}] (${reason})${errors}${state}`,
    );
  }
}
