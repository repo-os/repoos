import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../src");
const appRoot = resolve(__dirname, "..");
const tabs = readFileSync(resolve(root, "components/MobileTabs.vue"), "utf8");
const heads = readFileSync(resolve(root, "components/FloatingHeads.vue"), "utf8");
const css = readFileSync(resolve(root, "style.css"), "utf8");
const statusBar = readFileSync(resolve(root, "components/IntegrationStatusBar.vue"), "utf8");
const topBar = readFileSync(resolve(root, "components/TopBar.vue"), "utf8");
const noticeBell = readFileSync(resolve(root, "components/NoticeBell.vue"), "utf8");
const searchBar = readFileSync(resolve(root, "components/SearchBar.vue"), "utf8");
const workView = readFileSync(resolve(root, "views/WorkView.vue"), "utf8");
const agentsView = readFileSync(resolve(root, "views/AgentsView.vue"), "utf8");
const diffView = readFileSync(resolve(root, "views/DiffView.vue"), "utf8");
const sidebar = readFileSync(resolve(root, "components/Sidebar.vue"), "utf8");
const indexHtml = readFileSync(resolve(appRoot, "index.html"), "utf8");

describe("mobile touch affordances", () => {
  it("keeps agent launch actions visible and comfortably tappable when heads are hidden", () => {
    expect(tabs).toMatch(
      /v-if="!floatingHeadsVisible"[\s\S]*?visibleAgentShortcuts[\s\S]*?class="mobile-more-link mobile-more-agent-link"/,
    );
    expect(tabs).toContain("floatingHeadEnabled");
    expect(tabs).toContain('event: "repoos:open-cto"');
    expect(tabs).toContain('event: "repoos:open-ross"');
    expect(tabs).toContain('event: "repoos:open-debugger"');
    expect(heads).toMatch(
      /<CTOPanel[\s\S]*<RepoGuideChat[\s\S]*<DebuggerChat[\s\S]*<div v-if="visible" class="stack"/,
    );
    expect(heads).toMatch(/function openHead[\s\S]*ui\.close\(\)[\s\S]*activeHead\.value = head/);
    expect(heads).toMatch(/repoos:open-cto"[\s\S]*openCto/);
    expect(css).toMatch(/\.mobile-more-link\s*\{[^}]*min-height:\s*52px/s);
    expect(css).toMatch(/\.mobile-more-agent-link\s*\{[^}]*width:\s*100%/s);
  });

  it("lets the narrow content and integration bar use the viewport width", () => {
    expect(css).toMatch(
      /@media \(max-width: 719\.98px\)[\s\S]*?#app\s*\{[^}]*--page-inline-end-inset:\s*0px/s,
    );
    expect(css).toMatch(
      /@media \(max-width: 719\.98px\)[\s\S]*?\.main\s*\{[^}]*padding-inline-end:\s*16px/s,
    );
    expect(statusBar).toMatch(
      /@media \(max-width: 719\.98px\)[\s\S]*?\.ibar-wrap\s*\{[^}]*right:\s*82px/s,
    );
    expect(css).toMatch(/--page-bottom-inset:\s*calc\(var\(--floating-head-stack-height\)/);
    expect(heads).toMatch(/@media \(max-width: 719\.98px\)/);
  });
});

describe("mobile web polish (#1139)", () => {
  it("gives top-bar controls a 44px touch target and keeps the project name visible", () => {
    // One header token (#1258): 44px at 900px and below, and every header
    // control reads it, so the touch targets grow together.
    expect(css).toMatch(
      /@media \(max-width: 900px\)\s*\{\s*\.topbar\s*\{\s*--topbar-control-h:\s*44px/s,
    );
    expect(css).toMatch(
      /\.theme-toggle\s*\{[^}]*width:\s*var\(--topbar-control-h\);[^}]*height:\s*var\(--topbar-control-h\)/s,
    );
    expect(css).toMatch(/\.repo-pill\s*\{[^}]*height:\s*var\(--topbar-control-h\)/s);
    expect(css).toMatch(/\.search-input\s*\{[^}]*height:\s*var\(--topbar-control-h\)/s);
    expect(topBar).toMatch(
      /\.help-menu-trigger\s*\{[^}]*width:\s*var\(--topbar-control-h\);[^}]*height:\s*var\(--topbar-control-h\)/s,
    );
    expect(topBar).toMatch(
      /\.user-menu-trigger\s*\{[^}]*width:\s*var\(--topbar-control-h\);[^}]*height:\s*var\(--topbar-control-h\)/s,
    );
    // #1152: the phone bar shows the current project name instead of an
    // icon-only colour swatch; long names ellipsize instead of overflowing.
    expect(topBar).toMatch(
      /@media \(max-width: 719\.98px\)\s*\{[\s\S]*?\.repo-pill-text\s*\{[^}]*display:\s*block;[\s\S]*?overflow:\s*hidden;[\s\S]*?text-overflow:\s*ellipsis;[\s\S]*?white-space:\s*nowrap/s,
    );
    expect(topBar).toMatch(
      /@media \(max-width: 719\.98px\)\s*\{[\s\S]*?\.repo-pill-wrapper\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-width:\s*0/s,
    );
    expect(topBar).toMatch(
      /@media \(max-width: 900px\)\s*\{[\s\S]*?\.logo-trigger\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;[^}]*margin-inline:\s*-6px/s,
    );
    expect(topBar).toContain(':aria-label="`Repo colour');
    expect(noticeBell).toMatch(
      /\.notice-bell-trigger\s*\{[^}]*width:\s*var\(--topbar-control-h\);[^}]*height:\s*var\(--topbar-control-h\)/s,
    );
  });

  it("keeps the preview marker from crowding the phone project name", () => {
    // The base `.preview-build-banner` rule is much later in the stylesheet,
    // so the hide rule must win by specificity rather than source order.
    expect(css).toMatch(
      /@media \(max-width: 719\.98px\)\s*\{[\s\S]*?\.topbar \.preview-build-banner\s*\{[^}]*display:\s*none/s,
    );
  });

  it("turns search into a compact accessible icon button on phones", () => {
    expect(css).toMatch(
      /@media \(max-width: 719\.98px\)\s*\{[\s\S]*?\.search-wrap\s*\{[^}]*flex:\s*0 0 var\(--topbar-control-h\);[\s\S]*?width:\s*var\(--topbar-control-h\)/s,
    );
    expect(css).toMatch(
      /@media \(max-width: 719\.98px\)\s*\{[\s\S]*?\.search-placeholder,[\s\S]*?\.search-input kbd\s*\{[^}]*display:\s*none/s,
    );
    expect(searchBar).toContain('aria-label="Search"');
  });

  it("hides keyboard-only hints on touch input", () => {
    // The rule keys off hover capability but also lists `pointer: coarse` so
    // touchscreen hybrids (which may still report hover) hide the hints too.
    expect(css).toMatch(
      /@media \(hover: none\)[^{]*\{[\s\S]*?\.search-input kbd\s*\{[^}]*display:\s*none/s,
    );
    expect(css).toMatch(
      /@media \(hover: none\)[^{]*\{[\s\S]*?\.search-overlay-keyboard-hint\s*\{[^}]*display:\s*none/s,
    );
    // The pill's tooltip no longer advertises keyboard commands at all.
    expect(searchBar).toContain('data-tip="Search"');
    expect(searchBar).not.toContain("↑↓ navigate");
  });

  it("raises touch-device inputs to 16px so iOS does not zoom on focus", () => {
    expect(css).toMatch(
      /@media \(pointer: coarse\)\s*\{[\s\S]*?\.ff-textarea,[\s\S]*?\.nt-body-textarea,[\s\S]*?\.search-overlay-input[\s\S]*?font-size:\s*16px/s,
    );
    expect(css).toMatch(
      /@media \(pointer: coarse\)\s*\{[\s\S]*?\.field input,[\s\S]*?\.field select[\s\S]*?font-size:\s*16px/s,
    );
  });

  it("fits landscape phones and 768px tablets without clipping", () => {
    // Compact shell: icon-only sidebar rail between phone and desktop.
    expect(css).toMatch(
      /@media \(min-width: 720px\) and \(max-width: 900px\)\s*\{[\s\S]*?\.sidebar\s*\{[^}]*width:\s*60px/s,
    );
    expect(css).toMatch(
      /@media \(min-width: 720px\) and \(max-width: 900px\)\s*\{[\s\S]*?\.nav-item \.nav-label[\s\S]*?display:\s*none/s,
    );
    expect(sidebar).toContain('class="nav-label"');
    // Work keeps search beside its title while its toolbar can wrap.
    expect(workView).toContain('class="work-header-actions"');
    expect(workView).toMatch(/\.work-header-actions\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(workView).toMatch(/\.work-header-actions\s*\{[^}]*min-width:\s*0/s);
    expect(css).toMatch(
      /@media \(min-width: 720px\) and \(max-width: 900px\)\s*\{[\s\S]*?\.page-header\s*\{[^}]*flex-wrap:\s*wrap/s,
    );
    // Agents sub-tabs wrap from tablet up (#1263); phones scroll one row (#1337).
    expect(css).toMatch(/\.agent-tabs\s*\{[^}]*flex-wrap:\s*wrap;/s);
    expect(css).toMatch(
      /@media \(max-width: 719\.98px\)\s*\{[\s\S]*?\.agent-tabs\s*\{[^}]*flex-wrap:\s*nowrap[\s\S]*?overflow-x:\s*auto/s,
    );
    expect(agentsView).toContain('class="agent-tabs"');
  });

  it("gives the full-screen diff Back control a 44px phone touch target (#1151)", () => {
    // DiffView styles are scoped to the SFC, so the phone floor lives there.
    expect(diffView).toMatch(
      /@media \(max-width: 719\.98px\), \(pointer: coarse\)\s*\{[\s\S]*?\.diff-back-btn\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px/s,
    );
    // The keyboard-only hint goes away on the same breakpoint, so the taller
    // control does not cost the filename any horizontal room.
    expect(diffView).toMatch(
      /@media \(max-width: 719\.98px\), \(pointer: coarse\)\s*\{[\s\S]*?\.diff-back-esc-hint\s*\{[^}]*display:\s*none/s,
    );
    expect(diffView).toMatch(
      /\.diff-back-btn:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ring\)/s,
    );
  });

  it("ships an installable PWA that opens Work with an iOS icon", () => {
    expect(indexHtml).toContain('rel="apple-touch-icon"');
    expect(indexHtml).toContain('href="/apple-touch-icon.png"');
  });
});
