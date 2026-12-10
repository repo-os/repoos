import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Dependencies are injected so discovery can be tested without contacting a phone. */
export interface PhoneDeployOptions {
  apk: string;
  packageId: string;
  activity: string;
  addressFile: string;
  defaultIp: string;
  address?: string;
  port?: string;
  scan: (ip: string) => Promise<number[]>;
  adb: (args: string[]) => Promise<string>;
}

/** Install an already-built APK and launch it using Android wireless debugging. */
export async function deployPhone(options: PhoneDeployOptions): Promise<string> {
  let saved = "";
  try {
    saved = (await readFile(options.addressFile, "utf8")).replace(/\s/g, "");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const fallbackIp = saved.split(":")[0] || options.defaultIp;
  const target =
    options.address || (options.port ? `${fallbackIp}:${options.port}` : saved || `${fallbackIp}:`);
  const [ip, port] = target.split(":");
  if (!ip || target.split(":").length !== 2)
    throw new Error("Phone address must be an IPv4 address or hostname followed by :port");

  const ready = async (serial: string): Promise<boolean> => {
    try {
      return (await options.adb(["-s", serial, "get-state"])).trim() === "device";
    } catch {
      return false;
    }
  };
  const connect = async (serial: string): Promise<boolean> => {
    if (await ready(serial)) return true;
    try {
      await options.adb(["connect", serial]);
    } catch {
      /* get-state is authoritative */
    }
    return ready(serial);
  };
  let serial = port && (await connect(`${ip}:${port}`)) ? `${ip}:${port}` : "";
  if (!serial) {
    const devices = await options.adb(["devices"]);
    serial =
      devices
        .split(/\r?\n/)
        .map((line) => line.trim().split(/\s+/))
        .find(([device, state]) => device.startsWith(`${ip}:`) && state === "device")?.[0] || "";
  }
  if (!serial) {
    if (port) await options.adb(["disconnect", `${ip}:${port}`]).catch(() => "");
    for (const candidate of await options.scan(ip)) {
      if (!Number.isInteger(candidate) || candidate < 1 || candidate > 65535) continue;
      const endpoint = `${ip}:${candidate}`;
      if (await connect(endpoint)) {
        serial = endpoint;
        break;
      }
      await options.adb(["disconnect", endpoint]).catch(() => "");
    }
  }
  if (!serial) throw new Error(`Cannot reach phone at ${ip} over adb`);
  if (serial !== saved) {
    await mkdir(dirname(options.addressFile), { recursive: true });
    await writeFile(options.addressFile, `${serial}\n`, { mode: 0o600 });
  }
  await options.adb(["-s", serial, "install", "-r", "-d", options.apk]);
  await options.adb(["-s", serial, "shell", "am", "force-stop", options.packageId]);
  await options.adb([
    "-s",
    serial,
    "shell",
    "am",
    "start",
    "-W",
    "-n",
    `${options.packageId}/${options.activity}`,
  ]);
  return serial;
}
