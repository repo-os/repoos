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
  const registration = new DriverRegistrationStore(ctx.config.root).current();
  const driver = registration && {
    name: registration.name,
    listeningSince: registration.listeningSince,
    lastSeen: registration.lastSeen,
  };
  return json(res, 200, {
    ok: true,
    ...brief,
    driver,
    driverRegistration: driverRegistrationView(ctx.config),
    noDriverListeningWarning: driverNoListenerWarningActive(),
  });
};

export const registerDriver: RouteHandler = async (ctx, req, res) => {
  const body = (await readBody(req)) as { name?: unknown; wakeMethod?: unknown } | null;
  if (body?.name !== undefined && (typeof body.name !== "string" || !body.name.trim()))
    return json(res, 400, { ok: false, error: "name must be a non-empty string" });
  if (
    body?.wakeMethod !== undefined &&
    body.wakeMethod !== null &&
    (typeof body.wakeMethod !== "string" ||
      !/^(codex-thread|claude-rc|command):.+$/s.test(body.wakeMethod.trim()))
  )
    return json(res, 400, {
      ok: false,
      error: "wakeMethod must be codex-thread:<id>, claude-rc:<session>, or command:<shell>",
    });
  const driver = new DriverRegistrationStore(ctx.config.root).register(
    typeof body?.name === "string" ? body.name.trim() : null,
    Date.now(),
    typeof body?.wakeMethod === "string" ? body.wakeMethod.trim() : null,
  );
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
  const body = (await readBody(req)) as { id?: unknown } | null;
  if (body?.id !== undefined && (typeof body.id !== "string" || body.id.length === 0))
    return json(res, 400, { ok: false, error: "invalid id" });
  new DriverRegistrationStore(ctx.config.root).unregister(body?.id as string | undefined);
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
