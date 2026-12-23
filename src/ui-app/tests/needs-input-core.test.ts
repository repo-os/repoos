import { describe, expect, it } from "vitest";
import {
  needsInputClearsOnNewEngineerRun,
  needsInputClearsOnSuccessfulReview,
  needsInputSuppressedOnReview,
} from "../../core/needs-input.js";

describe("needs-input core helpers", () => {
  it("suppresses dev-error on review tasks for card/drawer surfaces", () => {
    expect(
      needsInputSuppressedOnReview({
        status: "review",
        needsInput: true,
        needsInputReason: "dev-error",
      }),
    ).toBe(true);
    expect(
      needsInputSuppressedOnReview({
        status: "review",
        needsInput: true,
        needsInputReason: "review-failed",
      }),
    ).toBe(false);
  });

  it("clears watchdog-stuck on review after a successful review run", () => {
    expect(
      needsInputClearsOnSuccessfulReview({
        status: "review",
        needsInputReason: "watchdog-stuck",
      }),
    ).toBe(true);
    expect(
      needsInputClearsOnSuccessfulReview({
        status: "active",
        needsInputReason: "watchdog-stuck",
      }),
    ).toBe(false);
  });

  it("clears provider-failure, degenerate-output, dev-error, and watchdog-stuck when engineering resumes (#0716, #0993)", () => {
    expect(needsInputClearsOnNewEngineerRun("provider-failure")).toBe(true);
    expect(needsInputClearsOnNewEngineerRun("degenerate-output")).toBe(true);
    expect(needsInputClearsOnNewEngineerRun("dev-error")).toBe(true);
    expect(needsInputClearsOnNewEngineerRun("watchdog-stuck")).toBe(true);
    expect(needsInputClearsOnNewEngineerRun(undefined)).toBe(true);
  });

  it("clears repeated blocker and close-out gate flags when a human restarts engineering", () => {
    expect(needsInputClearsOnNewEngineerRun("repeated-engineer-blocker")).toBe(true);
    expect(needsInputClearsOnNewEngineerRun("closeout-repeated-gate-failure")).toBe(true);
  });

  it("clears a stale provider-failure once a later review run passes (#1288)", () => {
    expect(
      needsInputClearsOnSuccessfulReview({
        status: "review",
        needsInputReason: "provider-failure",
      }),
    ).toBe(true);
  });

  it("clears review-rounds-exhausted when a fresh review run completes", () => {
    expect(
      needsInputClearsOnSuccessfulReview({
        status: "review",
        needsInputReason: "review-rounds-exhausted",
      }),
    ).toBe(true);
  });
});
