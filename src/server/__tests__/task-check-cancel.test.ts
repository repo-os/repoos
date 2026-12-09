import { describe, expect, it } from "vitest";
import { TaskCheckManager } from "../task-check.js";

describe("merge-gate check cancellation", () => {
  it("waits for the registered close-out process to stop and records cancellation", async () => {
    const checks = new TaskCheckManager();
    let finish!: () => void;
    const run = checks.start("1313", "merge-gate", () => {});
    run.setCancel(
      () =>
        new Promise<boolean>((resolve) => {
          finish = () => {
            run.done(null);
            resolve(true);
          };
        }),
    );

    const cancelling = checks.cancel("1313");
    expect(checks.getRuns("1313")[0]).toMatchObject({ kind: "merge-gate", running: true });
    finish();

    await expect(cancelling).resolves.toEqual({
      ok: true,
      detail: "The merge-gate check stopped and was recorded as cancelled",
    });
    expect(checks.getRuns("1313")[0]).toMatchObject({ running: false, code: null });
  });
});
