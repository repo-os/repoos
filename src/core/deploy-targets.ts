/**
 * `[[deploy.targets]]` parsing (#1322). Node-free so Settings can reuse it later.
 */
import type { DeployRunnerConfig, DeployTargetConfig, DeployTargetType } from "./types.js";

const TARGET_TYPES = new Set<DeployTargetType>([
  "android-phone",
  "dev-channel",
  "cloudflare-site",
  "app-download",
]);

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function parseDeploySection(parsed: Record<string, unknown>): {
  deploy: DeployRunnerConfig | undefined;
  errors: string[];
} {
  const errors: string[] = [];
  const enabled = parsed["deploy.enabled"];
  const branch = typeof parsed["deploy.branch"] === "string" ? parsed["deploy.branch"].trim() : "";
  const worktree =
    typeof parsed["deploy.worktree"] === "string" ? parsed["deploy.worktree"].trim() : "";
  const stateDir =
    typeof parsed["deploy.stateDir"] === "string" ? parsed["deploy.stateDir"].trim() : "";
  const buildCommand =
    typeof parsed["deploy.buildCommand"] === "string" ? parsed["deploy.buildCommand"].trim() : "";
  const apk = typeof parsed["deploy.apk"] === "string" ? parsed["deploy.apk"].trim() : "";
  const lockWaitSeconds = positiveInt(parsed["deploy.lockWaitSeconds"]);
  const lockNoticeSeconds = positiveInt(parsed["deploy.lockNoticeSeconds"]);
  const queueCap = positiveInt(parsed["deploy.queueCap"]);
  const skipRaw = parsed["deploy.skipPathPatterns"];
  const skipPathPatterns = Array.isArray(skipRaw)
    ? skipRaw
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter(Boolean)
    : undefined;

  const hasDeployKeys =
    enabled !== undefined ||
    branch ||
    worktree ||
    stateDir ||
    buildCommand ||
    apk ||
    lockWaitSeconds !== undefined ||
    lockNoticeSeconds !== undefined ||
    queueCap !== undefined ||
    skipPathPatterns?.length;

  const targetsResult = parseDeployTargets(parsed);
  errors.push(...targetsResult.errors);

  if (!hasDeployKeys && !targetsResult.targets.length && enabled !== true) {
    return { deploy: undefined, errors };
  }

  const deploy: DeployRunnerConfig = {
    ...(enabled === true ? { enabled: true } : enabled === false ? { enabled: false } : {}),
    ...(branch ? { branch } : {}),
    ...(worktree ? { worktree } : {}),
    ...(stateDir ? { stateDir } : {}),
    ...(buildCommand ? { buildCommand } : {}),
    ...(apk ? { apk } : {}),
    ...(lockWaitSeconds !== undefined ? { lockWaitSeconds } : {}),
    ...(lockNoticeSeconds !== undefined ? { lockNoticeSeconds } : {}),
    ...(queueCap !== undefined ? { queueCap } : {}),
    ...(skipPathPatterns?.length ? { skipPathPatterns } : {}),
    ...(targetsResult.targets.length ? { targets: targetsResult.targets } : {}),
  };
  return { deploy, errors };
}

export function parseDeployTargets(parsed: Record<string, unknown>): {
  targets: DeployTargetConfig[];
  errors: string[];
} {
  const raw = parsed["deploy.targets"];
  const targets: DeployTargetConfig[] = [];
  const errors: string[] = [];
  if (raw === undefined) return { targets, errors };
  if (!Array.isArray(raw)) {
    errors.push("[deploy.targets] must be an array of tables");
    return { targets, errors };
  }
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      errors.push("[deploy.targets] ignoring a non-table row");
      continue;
    }
    const row = entry as Record<string, unknown>;
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!name) {
      errors.push("[deploy.targets] a target is missing a name");
      continue;
    }
    if (seen.has(name)) {
      errors.push(`[deploy.targets] duplicate target name "${name}"`);
      continue;
    }
    const typeRaw = typeof row.type === "string" ? row.type.trim() : "";
    if (!TARGET_TYPES.has(typeRaw as DeployTargetType)) {
      errors.push(
        `[deploy.targets] ${name}: type must be one of ${[...TARGET_TYPES].join(", ")}` +
          (typeRaw ? ` (got "${typeRaw}")` : ""),
      );
      continue;
    }
    const type = typeRaw as DeployTargetType;
  const target: DeployTargetConfig = { name, type };
    const stringField = (key: keyof DeployTargetConfig, label: string): void => {
      const value = row[label];
      if (typeof value === "string" && value.trim()) {
        (target as unknown as Record<string, string>)[key as string] = value.trim();
      }
    };
    stringField("packageId", "packageId");
    stringField("activity", "activity");
    stringField("addressFile", "addressFile");
    stringField("defaultIp", "defaultIp");
    stringField("tokenEnv", "tokenEnv");
    stringField("tokenFile", "tokenFile");
    stringField("stageDir", "stageDir");
    stringField("publicCacheDir", "publicCacheDir");
    stringField("publicSiteUrl", "publicSiteUrl");
    stringField("stageSiteCommand", "stageSiteCommand");
    stringField("publishCommand", "publishCommand");
    stringField("siteRoot", "siteRoot");
    stringField("downloadPath", "downloadPath");
    const scanFrom = positiveInt(row.scanFrom);
    const scanTo = positiveInt(row.scanTo);
    if (scanFrom !== undefined) target.scanFrom = scanFrom;
    if (scanTo !== undefined) target.scanTo = scanTo;
    if (type === "android-phone") {
      if (!target.packageId || !target.activity) {
        errors.push(`[deploy.targets] ${name}: android-phone needs packageId and activity`);
        continue;
      }
    }
    if (type === "dev-channel") {
      if (!target.publishCommand) {
        errors.push(`[deploy.targets] ${name}: dev-channel needs publishCommand`);
        continue;
      }
    }
    if (type === "cloudflare-site" || type === "app-download") {
      if (!target.publishCommand) {
        errors.push(`[deploy.targets] ${name}: ${type} needs publishCommand`);
        continue;
      }
    }
    seen.add(name);
    targets.push(target);
  }
  return { targets, errors };
}

export function parseDeployConfig(parsed: Record<string, unknown>): {
  deploy: DeployRunnerConfig | undefined;
  errors: string[];
} {
  return parseDeploySection(parsed);
}

export function deployRunnerEnabled(deploy: DeployRunnerConfig | undefined): boolean {
  return deploy?.enabled === true && (deploy.targets?.length ?? 0) > 0;
}