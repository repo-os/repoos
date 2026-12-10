import { countSlotWaiters } from "./cross-process-slots.js";

/** Default hook/CLI queue depth before newer runs are dropped (#1322). */
export const DEFAULT_DEPLOY_QUEUE_CAP = 32;

/** True when the lock wait list is already at the configured cap. */
export function deployQueueSaturated(lockRoot: string, queueCap: number): boolean {
  const cap = Math.max(1, Math.floor(queueCap));
  return countSlotWaiters(lockRoot) >= cap;
}
