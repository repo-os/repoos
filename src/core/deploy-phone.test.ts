import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deployPhone } from "./deploy-phone.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
describe("phone deployment", () => {
  it("uses an existing connection before scanning and preserves the saved IP for a port override", async () => {
    const dir = await mkdtemp(join(tmpdir(), "repoos-phone-"));
    dirs.push(dir);
    const addressFile = join(dir, "phone");
    await writeFile(addressFile, "100.1.2.3:1111\n");
    const calls: string[][] = [];
    let scanned = false;
    const serial = await deployPhone({
      apk: "/tmp/app.apk",
      packageId: "example.dev",
      activity: "example.MainActivity",
      addressFile,
      defaultIp: "100.9.9.9",
      port: "2222",
      scan: async () => {
        scanned = true;
        return [];
      },
      adb: async (args) => {
        calls.push(args);
        if (args[0] === "devices") return "List of devices attached\n100.1.2.3:3333\tdevice\n";
        if (args[2] === "get-state") return "offline";
        return "";
      },
    });
    expect(serial).toBe("100.1.2.3:3333");
    expect(calls[0]).toEqual(["-s", "100.1.2.3:2222", "get-state"]);
    expect(scanned).toBe(false);
    expect(await readFile(addressFile, "utf8")).toBe(`${serial}\n`);
  });

  it("does not install or change the saved address when discovery fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "repoos-phone-"));
    dirs.push(dir);
    const addressFile = join(dir, "phone");
    await writeFile(addressFile, "100.1.2.3:1111\n");
    const calls: string[][] = [];
    await expect(
      deployPhone({
        apk: "/tmp/app.apk",
        packageId: "example.dev",
        activity: "example.MainActivity",
        addressFile,
        defaultIp: "100.9.9.9",
        scan: async () => [2222],
        adb: async (args) => {
          calls.push(args);
          return args[2] === "get-state" ? "offline" : "";
        },
      }),
    ).rejects.toThrow("Cannot reach phone");
    expect(calls.some((args) => args.includes("install"))).toBe(false);
    expect(await readFile(addressFile, "utf8")).toBe("100.1.2.3:1111\n");
  });

  it("discovers a changed port and installs and launches the configured app", async () => {
    const dir = await mkdtemp(join(tmpdir(), "repoos-phone-"));
    dirs.push(dir);
    const calls: string[][] = [];
    const serial = await deployPhone({
      apk: "/tmp/app.apk",
      packageId: "example.dev",
      activity: "example.MainActivity",
      addressFile: join(dir, "phone"),
      defaultIp: "100.1.2.3",
      address: "100.1.2.3:1234",
      scan: async () => [4321],
      adb: async (args) => {
        calls.push(args);
        if (args[0] === "devices") return "List of devices attached\n";
        if (args[2] === "get-state") return args[1].endsWith(":4321") ? "device\n" : "offline\n";
        return "";
      },
    });
    expect(serial).toBe("100.1.2.3:4321");
    expect(await readFile(join(dir, "phone"), "utf8")).toBe(`${serial}\n`);
    expect(calls.slice(-3)).toEqual([
      ["-s", serial, "install", "-r", "-d", "/tmp/app.apk"],
      ["-s", serial, "shell", "am", "force-stop", "example.dev"],
      ["-s", serial, "shell", "am", "start", "-W", "-n", "example.dev/example.MainActivity"],
    ]);
  });

  it("does not launch the app when installation fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "repoos-phone-"));
    dirs.push(dir);
    const calls: string[][] = [];
    await expect(
      deployPhone({
        apk: "/tmp/app.apk",
        packageId: "example.dev",
        activity: "example.MainActivity",
        addressFile: join(dir, "phone"),
        defaultIp: "100.1.2.3",
        address: "100.1.2.3:1234",
        scan: async () => [],
        adb: async (args) => {
          calls.push(args);
          if (args[2] === "get-state") return "device";
          if (args.includes("install")) throw new Error("install failed");
          return "";
        },
      }),
    ).rejects.toThrow("install failed");
    expect(calls.some((args) => args.includes("force-stop") || args.includes("start"))).toBe(false);
  });
});
