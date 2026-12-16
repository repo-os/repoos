/** Advisory driver lease, persisted across server reloads. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const DRIVER_LEASE_MS = 90_000;

export interface DriverRegistration {
  id: string;
  name: string | null;
  listeningSince: string;
  lastSeen: string;
  wakeMethod?: string | null;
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
    (!("wakeMethod" in value) || value.wakeMethod === null || typeof value.wakeMethod === "string")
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
    writeFileSync(temp, JSON.stringify(value));
    renameSync(temp, this.path);
  }

  current(now = Date.now()): DriverRegistration | null {
    const registration = this.read();
    if (!registration || now - Date.parse(registration.lastSeen) >= DRIVER_LEASE_MS) return null;
    return registration;
  }

  register(
    name: string | null,
    now = Date.now(),
    wakeMethod: string | null = null,
  ): DriverRegistration {
    const at = new Date(now).toISOString();
    const registration = { id: randomUUID(), name, listeningSince: at, lastSeen: at, wakeMethod };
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

  unregister(id?: string): boolean {
    const registration = this.read();
    if (!registration) return false;
    if (id !== undefined && (id.length === 0 || registration.id !== id)) return false;
    this.write(null);
    return true;
  }
}
