import type { Task } from "../../../core/types.js";
import { hasAiTaggedCriteria, hasHumanTaggedCriteria } from "../../../core/human-step-tags.js";
import { MAX_AUTO_REVIEW_ROUNDS, needsInputSuppressedOnReview } from "../../../core/needs-input.js";
import { stripReviewVerdictPrefix } from "../../../core/review-verdict.js";

/**
 * Copy and labels for `needs_input` on board cards and the task drawer (#0511).
 * Single source so card status lines, header chips, and banners stay aligned.
 */

export { needsInputSuppressedOnReview } from "../../../core/needs-input.js";

export function needsInputSurfaces(
  task: Pick<Task, "status" | "needsInput" | "needsInputReason">,
): boolean {
  return Boolean(task.needsInput && !needsInputSuppressedOnReview(task));
}

export const STALE_REVIEW_DEV_ERROR_BANNER =
  "This task is already in review — the dev-error flag is stale from handoff and can be dismissed if the reviewer report looks fine.";

/** Short top-line chip copy for the task drawer header (#0952). */
export const NEEDS_INPUT_COMPACT_CHIP_LABELS: Record<string, string> = {
  "review-failed": "Review failed",
  "review-rounds-exhausted": "Review issues",
  "review-human-attention": "Review issues",
  "evidence-gap-exhausted": "Evidence missing",
  "dev-error": "Agent failed",
  "provider-failure": "Provider error",
  "degenerate-output": "Agent failed",
  "check-failed-after-retries": "Checks failed",
  "cto-escalation": "Agent asked",
  "watchdog-stuck": "No agent running",
  "closeout-repeated-gate-failure": "Close-out gate repeated",
  "repeated-engineer-blocker": "Same blocker repeated",
  underspecified: "Not fleshed out",
  "needs-human-step": "Needs human",
  questions: "Agent asked",
};

export const NEEDS_INPUT_STATUS_LABELS: Record<string, string> = {
  "review-failed": "Reviewer failed — no report",
  "review-rounds-exhausted": "Review still finding issues",
  "review-human-attention": "Repeated review classes — human check",
  "evidence-gap-exhausted": "Handoff evidence still missing",
  "dev-error": "Agent exited with error",
  "provider-failure": "Provider or credit error",
  "degenerate-output": "Degenerate agent output",
  "check-failed-after-retries": "Checks failed after retries",
  "cto-escalation": "Agent asked a question",
  "watchdog-stuck": "No agent running",
  "closeout-repeated-gate-failure": "Same close-out gate failed twice",
  "repeated-engineer-blocker": "Engineer reported the same blocker twice",
  underspecified: "Not fully fleshed out",
  "needs-human-step": "Needs human step",
  questions: "Agent asked a question",
};

export const NEEDS_INPUT_BANNER_LABELS: Record<string, string> = {
  "review-failed": "The reviewer crashed or timed out without producing a report.",
  "review-rounds-exhausted": `The reviewer has sent this back to the engineer ${MAX_AUTO_REVIEW_ROUNDS} times and still found issues. No review is running now.`,
  "review-human-attention":
    "Reviews keep finding the same classes of bug after several passes. A human should look before another round.",
  "evidence-gap-exhausted":
    "Automatic re-capture still could not produce usable handoff shots. Fix the shot plan or refresh evidence, then review again.",
  "dev-error": "The agent exited with an error.",
  "provider-failure": "The model provider returned a credit, auth, or availability error.",
  "degenerate-output": "The agent looped on repetitive or runaway output and was stopped.",
  "check-failed-after-retries": "Checks failed after automatic retries.",
  "cto-escalation": "The CTO agent flagged this for a human decision.",
  "watchdog-stuck": "The task went quiet with no agent running.",
  "closeout-repeated-gate-failure":
    "The same close-out check failed twice. Review the gate output and fix the failure before trying Move to done again.",
  "repeated-engineer-blocker":
    "The engineer ended two turns in a row reporting the same blocker. Review the blocker and decide how work should continue.",
  underspecified:
    "This task doesn't look fully fleshed out yet — probably the PM agent didn't finish writing it.",
  "needs-human-step":
    "The acceptance criteria mix agent work with steps only a human can run (device, account, or external registration).",
  questions: "The agent is waiting on your answer before it can continue.",
};

export const NEEDS_INPUT_SUGGESTION_LABELS: Record<string, string> = {
  "review-failed":
    "Try Review again from the Review tab (or Restart work if the task is back in active). If it keeps failing, check the CLI/model picker there — an invalid pairing (e.g. after switching CLI) causes exactly this.",
  "review-rounds-exhausted":
    "Read the latest review report, then send it to the engineer, fix it yourself, or move to done if the remaining findings are acceptable. A review already finished with findings, so re-reviewing the same code would just repeat it — review again after the fixes.",
  "review-human-attention":
    "Read the newest report's repeated-class summary, then send it to the engineer, fix it yourself, or rescope the task if the loop is not converging. Another pass on the same code is unlikely to help.",
  "evidence-gap-exhausted":
    "Open the review report's Evidence section, update `## Shots` on the task if needed, use Refresh evidence on the Changes tab (or `repoos verify <id>`), then Review again. Only send to the engineer if the shot plan itself needs editing.",
  "dev-error":
    "Restart work to resume the agent, or reply below with more context first. If it keeps failing on the same error, check the coding agent/model picker above — a CLI switch without a matching model pin causes exactly this.",
  "provider-failure":
    "Add credits or fix the API key on the Providers page, then Restart work. Consider a per-task model override if this model stays unavailable.",
  "degenerate-output":
    "Restart work with a different model or agent, or narrow the task scope. If it repeats, move the task to a stronger model via per-task override.",
  "check-failed-after-retries":
    "Open the Debug tab for the failing check output, fix the issue or adjust the check plan, then Restart work. Move to done only after checks pass.",
  "watchdog-stuck":
    "On a review task, use Review again. On an active task, restart work when no agent is running.",
  "closeout-repeated-gate-failure":
    "Open the close-out check output, fix the repeated failure, and retry Move to done after the gate passes.",
  "repeated-engineer-blocker":
    "Read the latest turn reports and reply with a decision or unblock the engineer before restarting work.",
  "cto-escalation": "Open the PM tab and send a reply — the flag clears when your message is sent.",
  underspecified:
    "Send it to the PM agent to flesh it out, or write the missing sections yourself.",
  "needs-human-step":
    "Split the human-only verification into its own task, or rewrite the acceptance criteria so agents are not asked to prove device or account outcomes.",
  "closeout-worktree-dirty":
    "The branch is already merged into main. Inspect the kept worktree if you want its uncommitted files, or Clear worktree to force-remove it and delete the merged branch.",
  questions: "Open the PM tab to answer — your reply is sent with the questions attached.",
};

export type NeedsInputPrimaryActionKind =
  | "restart"
  | "review"
  | "send-engineer"
  | "answer"
  | "send-pm"
  | "send-human-step-pm"
  | "split-human-step";

export interface NeedsInputPrimaryAction {
  kind: NeedsInputPrimaryActionKind;
  label: string;
}

/** Context for whether Restart / Review again is actually allowed by the server. */
export interface NeedsInputActionContext {
  status: string;
  agentRunning: boolean;
  humanStepSplitAvailable?: boolean;
}

const REVIEW_AGAIN_ACTION: NeedsInputPrimaryAction = {
  kind: "review",
  label: "Review again (clears this)",
};

const SEND_ENGINEER_ACTION: NeedsInputPrimaryAction = {
  kind: "send-engineer",
  label: "Send to engineer",
};

const RESTART_ACTION: NeedsInputPrimaryAction = {
  kind: "restart",
  label: "Restart work (clears this)",
};

const ANSWER_IN_PM_ACTION: NeedsInputPrimaryAction = {
  kind: "answer",
  label: "Answer in PM",
};

const PM_REPLY_ACTION: NeedsInputPrimaryAction = {
  kind: "answer",
  label: "Reply in PM (clears when sent)",
};

const SEND_TO_PM_ACTION: NeedsInputPrimaryAction = {
  kind: "send-pm",
  label: "Send to PM (fleshes this out)",
};

const SPLIT_HUMAN_STEP_ACTION: NeedsInputPrimaryAction = {
  kind: "split-human-step",
  label: "Split human steps into a held task",
};

const SEND_HUMAN_STEP_PM_ACTION: NeedsInputPrimaryAction = {
  kind: "send-human-step-pm",
  label: "Split human step into its own task",
};

export function humanStepSplitAvailable(task: Pick<Task, "body">): boolean {
  return hasHumanTaggedCriteria(task.body) && hasAiTaggedCriteria(task.body);
}

function canRestartWork(ctx: NeedsInputActionContext): boolean {
  return ctx.status === "ready" || (ctx.status === "active" && !ctx.agentRunning);
}

/** Normalize watchdog detail strings and legacy reason shapes to a lookup key. */
export function resolveNeedsInputReasonKey(
  reason: string | undefined,
  hasQuestions: boolean,
): string | undefined {
  if (hasQuestions && (!reason || reason === "cto-escalation")) {
    return reason === "cto-escalation" ? "cto-escalation" : "questions";
  }
  if (!reason) return undefined;
  if (reason.startsWith("check-failed-after-retries")) return "check-failed-after-retries";
  return reason;
}

export function needsInputStatusLabel(reason: string | undefined, hasQuestions = false): string {
  const key = resolveNeedsInputReasonKey(reason, hasQuestions);
  return (key && NEEDS_INPUT_STATUS_LABELS[key]) || "Needs your input";
}

/** A few words for the drawer's single header chip; full text lives in the waiting card and Debug tab. */
export function needsInputCompactChipLabel(
  reason: string | undefined,
  hasQuestions = false,
): string {
  const key = resolveNeedsInputReasonKey(reason, hasQuestions);
  if (!key) return "Needs input";
  return NEEDS_INPUT_COMPACT_CHIP_LABELS[key] ?? "Needs input";
}

export function needsInputBannerText(
  reason: string | undefined,
  hasQuestions = false,
  detail?: string,
): string {
  const key = resolveNeedsInputReasonKey(reason, hasQuestions);
  if (key === "needs-human-step" && detail?.trim()) return detail.trim();
  return (
    (key && NEEDS_INPUT_BANNER_LABELS[key]) ||
    "The agent needs your input — use the actions below to continue."
  );
}

/** Hide detail when it would repeat the banner line (#0778). */
export function needsInputDetailVisible(
  reason: string | undefined,
  detail: string | undefined,
  hasQuestions = false,
): boolean {
  if (!detail?.trim()) return false;
  return detail.trim() !== needsInputBannerText(reason, hasQuestions).trim();
}

/** Card and drawer detail under the needs-input banner (#0832). */
export function formatNeedsInputDetailForDisplay(
  reason: string | undefined,
  detail: string | undefined,
  hasQuestions = false,
): string | null {
  if (!needsInputDetailVisible(reason, detail, hasQuestions)) return null;
  const raw = detail!.trim();
  if (reason === "review-rounds-exhausted") {
    const withoutVerdict = stripReviewVerdictPrefix(raw);
    return withoutVerdict || null;
  }
  return raw;
}

/** True when the card or drawer should clamp a needs-input detail line (#1034). */
export function needsInputDetailUsesLineClamp(
  reason: string | undefined,
  detail: string | null | undefined,
  hasQuestions = false,
): boolean {
  return formatNeedsInputDetailForDisplay(reason, detail ?? undefined, hasQuestions) !== null;
}

export function needsInputSuggestionText(
  reason: string | undefined,
  hasQuestions = false,
): string | null {
  const key = resolveNeedsInputReasonKey(reason, hasQuestions);
  return (key && NEEDS_INPUT_SUGGESTION_LABELS[key]) || null;
}

export function needsInputPrimaryAction(
  reason: string | undefined,
  hasQuestions: boolean,
  ctx: NeedsInputActionContext,
): NeedsInputPrimaryAction | null {
  const key = resolveNeedsInputReasonKey(reason, hasQuestions);
  switch (key) {
    case "review-failed":
      if (ctx.status === "review") return REVIEW_AGAIN_ACTION;
      return canRestartWork(ctx) ? RESTART_ACTION : null;
    case "review-rounds-exhausted":
      // A review already finished with findings: the next step is acting on
      // them, not paying for another review of the same code.
      return ctx.status === "review" ? SEND_ENGINEER_ACTION : null;
    case "review-human-attention":
      return ctx.status === "review" ? SEND_ENGINEER_ACTION : null;
    case "evidence-gap-exhausted":
      return ctx.status === "review" ? REVIEW_AGAIN_ACTION : null;
    case "watchdog-stuck":
      if (ctx.status === "review") return REVIEW_AGAIN_ACTION;
      return canRestartWork(ctx) ? RESTART_ACTION : null;
    case "dev-error":
    case "provider-failure":
    case "degenerate-output":
    case "check-failed-after-retries":
    case "closeout-repeated-gate-failure":
    case "repeated-engineer-blocker":
      return canRestartWork(ctx) ? RESTART_ACTION : null;
    case "cto-escalation":
      return PM_REPLY_ACTION;
    case "questions":
      return ANSWER_IN_PM_ACTION;
    case "underspecified":
      return SEND_TO_PM_ACTION;
    case "needs-human-step":
      return ctx.humanStepSplitAvailable ? SPLIT_HUMAN_STEP_ACTION : SEND_HUMAN_STEP_PM_ACTION;
    default:
      return null;
  }
}
