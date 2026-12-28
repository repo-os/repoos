/** CTO board brief (#0731) — the live handoff snapshot. */
import type { RouteHandler } from "./types.js";
import { json, readBody } from "./utils.js";
import { DriverRegistrationStore } from "../driver-registration.js";
import { assembleDriverBrief } from "../driver-brief.js";
import {
  driverNoListenerWarningActive,
  driverRegistrationView,
  reconcileNoDriverListening,
} from "../driver-no-listener.js";
import { GROK_BUILD_AGENT_ID, validateGrokBuildRegistration } from "../driver-wake-grok-build.js";
import { grokBuildWakeDisabled } from "../driver-wake.js";

export const getDriverBrief: RouteHandler = async (ctx, _req, res) => {
  await ctx.indexReady;
  const brief = await assembleDriverBrief({
    config: ctx.config,
    index: ctx.index,
    runner: ctx.runner,
    jobCoordinator: ctx.jobCoordinator,
    closeOutOutcomes: ctx.closeOutOutcomes,
    remoteValidator: ctx.remoteValidator,
    awakeClock: ctx.awakeClock,
    taskChecks: ctx.taskChecks,
  });
  const candidateRegistration = new DriverRegistrationStore(ctx.config.root).current();
  const registration =
    candidateRegistration?.wakeMethod?.startsWith("grok-build:") &&
    grokBuildWakeDisabled(ctx.config.root)
      ? null
      : candidateRegistration;
  const candidateWakeRegistration = new DriverRegistrationStore(ctx.config.root).currentWake();
  const wakeRegistration =
    candidateWakeRegistration?.wakeMethod?.startsWith("grok-build:") &&
    grokBuildWakeDisabled(ctx.config.root)
      ? null
      : candidateWakeRegistration;
  const driver = registration && {
    name: registration.name,
    listeningSince: registration.listeningSince,
    lastSeen: registration.lastSeen,
  };
  const effectiveDriver =
    driver ??
    (wakeRegistration
      ? {
          name: wakeRegistration.name,
          listeningSince: wakeRegistration.listeningSince,
          lastSeen: wakeRegistration.lastSeen,
        }
      : null);
  return json(res, 200, {
    ok: true,
    ...brief,
    driver: effectiveDriver,
    driverWakeActive: !!wakeRegistration,
    driverRegistration: driverRegistrationView(ctx.config),
    noDriverListeningWarning: driverNoListenerWarningActive(),
  });
};

export const registerDriver: RouteHandler = async (ctx, req, res) => {
  const body = (await readBody(req)) as {
    name?: unknown;
    wakeMethod?: unknown;
    wakeEndpoint?: unknown;
  } | null;
  if (body?.name !== undefined && (typeof body.name !== "string" || !body.name.trim()))
    return json(res, 400, { ok: false, error: "name must be a non-empty string" });
  if (
    body?.wakeMethod !== undefined &&
    body.wakeMethod !== null &&
    (typeof body.wakeMethod !== "string" ||
      (!/^(codex-thread|claude-rc|command):.+$/s.test(body.wakeMethod.trim()) &&
        !/^grok-build:.+$/.test(body.wakeMethod.trim())))
  )
    return json(res, 400, {
      ok: false,
      error:
        "wakeMethod must be codex-thread:<id>, claude-rc:<session>, command:<shell>, or grok-build:bc-<uuid>",
    });
  let wakeMethod = typeof body?.wakeMethod === "string" ? body.wakeMethod.trim() : body?.wakeMethod;
  if (typeof wakeMethod === "string" && wakeMethod.startsWith("grok-build:")) {
    const id = wakeMethod.slice("grok-build:".length);
    if (!GROK_BUILD_AGENT_ID.test(id))
      return json(res, 400, {
        ok: false,
        error: "Grok Build wake id must be grok-build:bc-<uuid>.",
      });
    try {
      wakeMethod = `grok-build:${await validateGrokBuildRegistration(ctx.config, id)}`;
    } catch (error) {
      return json(res, 400, {
        ok: false,
        error: error instanceof Error ? error.message : "Could not verify Grok Build Project.",
      });
    }
  }
  if (body?.wakeEndpoint !== undefined) {
    const endpoint = body.wakeEndpoint as {
      socketPath?: unknown;
      token?: unknown;
      sessionRegistryPath?: unknown;
    } | null;
    if (
      !body?.wakeMethod ||
      typeof body.wakeMethod !== "string" ||
      !body.wakeMethod.startsWith("claude-rc:") ||
      typeof endpoint?.socketPath !== "string" ||
      !endpoint.socketPath.startsWith("/") ||
      typeof endpoint.token !== "string" ||
      endpoint.token.length === 0 ||
      typeof endpoint.sessionRegistryPath !== "string" ||
      !endpoint.sessionRegistryPath.startsWith("/")
    )
      return json(res, 400, {
        ok: false,
        error: "wakeEndpoint is only valid for claude-rc with a local socket and token",
      });
  }
  if (
    body &&
    "wakeMethod" in body &&
    typeof body.wakeMethod === "string" &&
    body.wakeMethod.startsWith("claude-rc:") &&
    !body.wakeEndpoint
  )
    return json(res, 400, { ok: false, error: "claude-rc requires a session inbox endpoint" });
  const driver = new DriverRegistrationStore(ctx.config.root).register(
    typeof body?.name === "string" ? body.name.trim() : null,
    Date.now(),
    body && "wakeMethod" in body ? (typeof wakeMethod === "string" ? wakeMethod : null) : undefined,
    body?.wakeEndpoint as { socketPath: string; token: string } | undefined,
  );
  ctx.reconcileDriverWake?.(true);
  await reconcileNoDriverListening({
    config: ctx.config,
    index: ctx.index,
    runner: ctx.runner,
    jobCoordinator: ctx.jobCoordinator,
    closeOutOutcomes: ctx.closeOutOutcomes,
    reviews: ctx.reviews,
    attentionEvents: ctx.attentionEvents,
    bumpAttention: () => ctx.emitEvent({ type: "attention.updated", at: new Date().toISOString() }),
  });
  return json(res, 200, { ok: true, driver });
};

export const heartbeatDriver: RouteHandler = async (ctx, req, res) => {
  const body = (await readBody(req)) as { id?: unknown; resume?: unknown } | null;
  if (body?.resume !== undefined && typeof body.resume !== "boolean")
    return json(res, 400, { ok: false, error: "invalid resume" });
  if (typeof body?.id !== "string") return json(res, 400, { ok: false, error: "id is required" });
  const driver = new DriverRegistrationStore(ctx.config.root).heartbeat(
    body.id,
    Date.now(),
    body.resume === true,
  );
  if (driver) {
    await reconcileNoDriverListening({
      config: ctx.config,
      index: ctx.index,
      runner: ctx.runner,
      jobCoordinator: ctx.jobCoordinator,
      closeOutOutcomes: ctx.closeOutOutcomes,
      reviews: ctx.reviews,
      attentionEvents: ctx.attentionEvents,
      bumpAttention: () =>
        ctx.emitEvent({ type: "attention.updated", at: new Date().toISOString() }),
    });
  }
  return json(res, driver ? 200 : 409, { ok: !!driver, driver });
};

export const unregisterDriver: RouteHandler = async (ctx, req, res) => {
  const body = (await readBody(req)) as { id?: unknown; preserveWake?: unknown } | null;
  if (body?.id !== undefined && (typeof body.id !== "string" || body.id.length === 0))
    return json(res, 400, { ok: false, error: "invalid id" });
  new DriverRegistrationStore(ctx.config.root).unregister(
    body?.id as string | undefined,
    body?.preserveWake === true,
  );
  ctx.reconcileDriverWake?.(body?.preserveWake !== true);
  await reconcileNoDriverListening({
    config: ctx.config,
    index: ctx.index,
    runner: ctx.runner,
    jobCoordinator: ctx.jobCoordinator,
    closeOutOutcomes: ctx.closeOutOutcomes,
    reviews: ctx.reviews,
    attentionEvents: ctx.attentionEvents,
    bumpAttention: () => ctx.emitEvent({ type: "attention.updated", at: new Date().toISOString() }),
  });
  return json(res, 200, { ok: true });
};
