/**
 * Browser-dev fixtures for screenshots and tests (`?fixture=empty` etc.).
 * Never used on native builds — only query params on the Vite dev server.
 */
import type { ServerEntry } from "./types";
import type { TailnetServer } from "./tailnet";
import { normalizeAppearanceMode, normalizeDesignThemeId } from "./theme-core";
import type { AppearanceMode, DesignThemeId } from "./theme-core";

export type HubFixture =
  | "empty"
  | "one"
  | "many"
  | "unreachable"
  | "settings"
  | "add"
  | "discover"
  | "lock";

const FIXTURE_SERVERS: Record<
  Exclude<HubFixture, "settings" | "add" | "discover" | "lock">,
  ServerEntry[]
> = {
  empty: [],
  one: [
    {
      id: "fx-1",
      url: "https://dev.repoos.org",
      name: "dev",
      order: 0,
      createdAt: 1,
    },
  ],
  many: [
    {
      id: "fx-1",
      url: "https://dev.repoos.org",
      name: "dev",
      order: 0,
      createdAt: 1,
    },
    {
      id: "fx-2",
      url: "https://celleris.repoos.org",
      name: "celleris",
      order: 1,
      createdAt: 2,
    },
    {
      id: "fx-3",
      url: "https://staging.repoos.org",
      name: "staging",
      order: 2,
      createdAt: 3,
    },
    ...Array.from({ length: 6 }, (_, index) => ({
      id: `fx-${index + 4}`,
      url: `https://node-${index + 4}.repoos.org`,
      name: `node-${index + 4}`,
      order: index + 3,
      createdAt: index + 4,
    })),
  ],
  unreachable: [
    {
      id: "fx-dead",
      url: "https://offline.example.test",
      name: "offline",
      order: 0,
      createdAt: 1,
    },
  ],
};

export function readHubFixture(): HubFixture | null {
  // Vite replaces DEV at build time, so query fixtures cannot affect production
  // server lists, lock settings, or authentication decisions.
  if (typeof window === "undefined" || !import.meta.env.DEV) return null;
  const raw = new URLSearchParams(window.location.search).get("fixture")?.trim().toLowerCase();
  if (!raw) return null;
  const allowed: HubFixture[] = [
    "empty",
    "one",
    "many",
    "unreachable",
    "settings",
    "add",
    "discover",
    "lock",
  ];
  return allowed.includes(raw as HubFixture) ? (raw as HubFixture) : null;
}

/** Theme override for repeatable browser-only visual review across all Hub themes. */
export function readHubThemeFixture(): {
  design: DesignThemeId;
  appearance: AppearanceMode;
} | null {
  if (typeof window === "undefined" || !import.meta.env.DEV) return null;
  const params = new URLSearchParams(window.location.search);
  const design = normalizeDesignThemeId(params.get("theme"));
  const appearance = normalizeAppearanceMode(params.get("appearance"));
  return design && appearance ? { design, appearance } : null;
}

/** Discovery sub-state for exercising loading, completed, empty, and failed dev views. */
export function readHubDiscoveryFixture(): "loading" | "results" | "empty" | "error" {
  if (typeof window === "undefined" || !import.meta.env.DEV) return "results";
  const raw = new URLSearchParams(window.location.search).get("discovery")?.trim().toLowerCase();
  return raw === "loading" || raw === "empty" || raw === "error" ? raw : "results";
}

export function fixtureServers(fixture: HubFixture | null): ServerEntry[] | null {
  if (!fixture || fixture === "settings" || fixture === "add") return null;
  if (fixture === "discover" || fixture === "lock") return FIXTURE_SERVERS.many;
  return FIXTURE_SERVERS[fixture] ?? null;
}

/** Deterministic browser-only biometric result for exercising the lock overlay. */
export function readLockFixtureResult(): boolean | null {
  // Vite replaces DEV at build time; production sessions always use native auth.
  if (!import.meta.env.DEV || readHubFixture() !== "lock") return null;
  const result = new URLSearchParams(window.location.search).get("auth");
  if (result === "success") return true;
  if (result === "failure") return false;
  return null;
}

/**
 * Browser-dev discovery results (`?fixture=discover`) so the picker's import
 * screen can be inspected without a tailnet. `dev.repoos.org` is already in the
 * `many` fixture to exercise the "Already saved" row; the HTTP and unreachable
 * rows exercise the two non-selectable messages.
 */
export function fixtureTailnetRows(): TailnetServer[] {
  return [
    {
      host: "bee",
      port: 7499,
      projectName: "dev",
      url: "https://dev.repoos.org",
      https: true,
    },
    {
      host: "thinkpad",
      port: 7819,
      projectName: "celleris-nightly",
      url: "https://thinkpad.tailc0c173.ts.net:8443",
      https: true,
    },
    {
      host: "thinkpad",
      port: 7578,
      projectName: "plain-http",
      url: "http://thinkpad.tailc0c173.ts.net:7578",
      https: false,
    },
    {
      host: "mini",
      unreachable: true,
      reason: "timed out",
    },
  ];
}

export function fixtureInitialRoute(
  fixture: HubFixture | null,
): "picker" | "settings" | "add" | "discover" {
  if (fixture === "settings") return "settings";
  if (fixture === "add") return "add";
  if (fixture === "discover") return "discover";
  return "picker";
}
