/**
 * When a driver is expected, warn after driver-needed work waits with nobody
 * listening (#1361). Pure logic — safe to unit test without the server.
 */
import type { RepoOSConfig } from "./types.js";

export const NO_DRIVER_LISTENING_ATTENTION_ID = "noDriverListening:board";

const DEFAULT_NO_LISTENER_THRESHOLD_MINUTES = 30;

export function driverExpected(config: RepoOSConfig): boolean {
  return config.driver?.expected === true;
}

export function driverNoListenerThresholdMs(config: RepoOSConfig): number {
  const raw = config.driver?.noListenerThresholdMinutes;
  const mins =
    typeof raw === "number" && Number.isFinite(raw) && raw >= 0
      ? raw
      : DEFAULT_NO_LISTENER_THRESHOLD_MINUTES;
  return mins * 60_000;
}

/** ISO timestamps for work that needs a driver (landable review, needs-input, failed close-out). */
export function driverNeededWaitAnchors(anchors: string[]): number | null {
  let oldest: number | null = null;
  for (const at of anchors) {
    const ms = Date.parse(at);
    if (!Number.isFinite(ms)) continue;
    if (oldest === null || ms < oldest) oldest = ms;
  }
  return oldest;
}

export function shouldRaiseNoDriverListening(
  config: RepoOSConfig,
  anchors: string[],
  hasLiveDriver: boolean,
  nowMs: number,
): boolean {
  if (!driverExpected(config) || hasLiveDriver || anchors.length === 0) return false;
  const oldest = driverNeededWaitAnchors(anchors);
  if (oldest === null) return false;
  return nowMs - oldest >= driverNoListenerThresholdMs(config);
}

export function noDriverListeningDetail(waitMinutes: number): string {
  const mins = Math.max(1, Math.round(waitMinutes));
  return (
    `Driver-needed work has been waiting about ${mins} minute${mins === 1 ? "" : "s"} ` +
    "with nobody listening. Run `repoos watch --needs-driver` in the background " +
    "or register with `repoos driver register --as <name>`."
  );
}
