/** Advisory driver lease, persisted across server reloads. */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const DRIVER_LEASE_MS = 90_000;

export interface DriverRegistration {
  id: string;
  name: string | null;
  listeningSince: string;
  lastSeen: string;
  wakeMethod?: string | null;
  wakeEndpoint?: { socketPath: string; token: string; sessionRegistryPath?: string } | null;
}

function isDriverRegistration(value: unknown): value is DriverRegistration {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    "name" in value &&
    (typeof value.name === "string" || value.name === null) &&
    "listeningSince" in value &&
    typeof value.listeningSince === "string" &&
    Number.isFinite(Date.parse(value.listeningSince)) &&
    "lastSeen" in value &&
    typeof value.lastSeen === "string" &&
    Number.isFinite(Date.parse(value.lastSeen)) &&
    (!("wakeMethod" in value) ||
      value.wakeMethod === null ||
      typeof value.wakeMethod === "string") &&
    (!("wakeEndpoint" in value) ||
      value.wakeEndpoint === null ||
      (typeof value.wakeEndpoint === "object" &&
        value.wakeEndpoint !== null &&
        "socketPath" in value.wakeEndpoint &&
        typeof value.wakeEndpoint.socketPath === "string" &&
        "token" in value.wakeEndpoint &&
        typeof value.wakeEndpoint.token === "string" &&
        (!("sessionRegistryPath" in value.wakeEndpoint) ||
          typeof value.wakeEndpoint.sessionRegistryPath === "string")))
  );
}

export class DriverRegistrationStore {
  private readonly path: string;

  constructor(root: string) {
    this.path = join(root, ".repoos", "driver-registration.json");
  }

  private read(): DriverRegistration | null {
    let serialized: string;
    try {
      serialized = readFileSync(this.path, "utf8");
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    }
    const value: unknown = JSON.parse(serialized);
    if (value === null) return null;
    return isDriverRegistration(value) ? value : null;
  }

  private write(value: DriverRegistration | null): void {
    mkdirSync(join(this.path, ".."), { recursive: true });
    const temp = `${this.path}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, this.path);
  }

  current(now = Date.now()): DriverRegistration | null {
    const registration = this.read();
    if (
      !registration ||
      (!registration.wakeMethod && now - Date.parse(registration.lastSeen) >= DRIVER_LEASE_MS)
    )
      return null;
    return registration;
  }

  /** Wake configuration is durable; the listening lease is intentionally short-lived. */
  currentWake(): DriverRegistration | null {
    const registration = this.read();
    return registration?.wakeMethod ? registration : null;
  }

  register(
    name: string | null,
    now = Date.now(),
    wakeMethod?: string | null,
    wakeEndpoint?: DriverRegistration["wakeEndpoint"],
  ): DriverRegistration {
    const at = new Date(now).toISOString();
    const existing = this.read();
    const registration = {
      id: randomUUID(),
      listeningSince: at,
      lastSeen: at,
      name: name ?? (wakeMethod === undefined ? (existing?.name ?? null) : null),
      wakeMethod: wakeMethod === undefined ? (existing?.wakeMethod ?? null) : wakeMethod,
      wakeEndpoint:
        wakeMethod === undefined
          ? (existing?.wakeEndpoint ?? null)
          : wakeMethod === existing?.wakeMethod
            ? (wakeEndpoint ?? existing?.wakeEndpoint ?? null)
            : (wakeEndpoint ?? null),
    };
    this.write(registration);
    return registration;
  }

  heartbeat(id: string, now = Date.now(), resume = false): DriverRegistration | null {
    const registration = resume ? this.read() : this.current(now);
    if (!registration || registration.id !== id) return null;
    if (resume && now - Date.parse(registration.lastSeen) >= DRIVER_LEASE_MS)
      registration.listeningSince = new Date(now).toISOString();
    registration.lastSeen = new Date(now).toISOString();
    this.write(registration);
    return registration;
  }

  unregister(id?: string, preserveWake = false): boolean {
    const registration = this.read();
    if (!registration) return false;
    if (id !== undefined && (id.length === 0 || registration.id !== id)) return false;
    this.write(
      preserveWake && registration.wakeMethod
        ? { ...registration, lastSeen: new Date(Date.now() - DRIVER_LEASE_MS).toISOString() }
        : null,
    );
    return true;
  }
}
