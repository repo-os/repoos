/**
 * `repoos upgrade` already fetches the release object GitHub returns for a
 * tag (including its notes body, #0361), but never read or printed it —
 * users saw only the version bump, with no way to know what changed short of
 * going to look at GitHub themselves (#0371).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  cmdUpgrade,
  parseChannel,
  packageManagerUpgrade,
  releaseNotesToPrint,
  upgradeRestartReminder,
  INSTALL_PAYLOAD_NAMES,
  isLegacyStateInstall,
  swapInstall,
} from "../../commands/upgrade";

describe("upgrade install migration safety", () => {
  it("keeps legacy state and unknown files and uses the install.sh payload list", () => {
    const home = mkdtempSync(join(tmpdir(), "repoos-upgrade-"));
    try {
      const legacy = join(home, ".repoos");
      mkdirSync(join(legacy, "cli"), { recursive: true });
      mkdirSync(join(legacy, "servers"));
      writeFileSync(join(legacy, "services.json"), "services");
      writeFileSync(join(legacy, "servers", "one.json"), "server");
      writeFileSync(join(legacy, "custom-data"), "keep");
      expect(isLegacyStateInstall(legacy, home)).toBe(true);
      expect(isLegacyStateInstall(join(home, "custom"), home)).toBe(false);
      const installer = readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), "../../../install.sh"),
        "utf8",
      );
      const declared = installer.match(/^PAYLOAD_NAMES="([^"]+)"$/m)?.[1].split(" ");
      expect(declared).toEqual(INSTALL_PAYLOAD_NAMES);
      for (const name of INSTALL_PAYLOAD_NAMES)
        rmSync(join(legacy, name), { recursive: true, force: true });
      expect(readFileSync(join(legacy, "services.json"), "utf8")).toBe("services");
      expect(readFileSync(join(legacy, "servers", "one.json"), "utf8")).toBe("server");
      expect(readFileSync(join(legacy, "custom-data"), "utf8")).toBe("keep");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("upgrades a standalone root while preserving non-program files", () => {
    const base = mkdtempSync(join(tmpdir(), "repoos-swap-"));
    try {
      const root = join(base, "install");
      const staged = join(base, "staged");
      mkdirSync(join(root, "cli"), { recursive: true });
      mkdirSync(join(root, "nested"), { recursive: true });
      mkdirSync(join(staged, "cli"), { recursive: true });
      writeFileSync(join(root, "nested", "keep.txt"), "keep");
      writeFileSync(join(root, "cli", "old.js"), "old");
      writeFileSync(join(staged, "cli", "index.js"), "new");
      swapInstall(root, staged);
      expect(readdirSync(join(root, "cli"))).toEqual(["index.js"]);
      expect(readFileSync(join(root, "nested", "keep.txt"), "utf8")).toBe("keep");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("repoos upgrade argument validation", () => {
  afterEach(() => {
    process.exitCode = 0;
    vi.restoreAllMocks();
  });

  it.each([
    [["--channel=beta"], "beta"],
    [["--channel", "canary"], "canary"],
    [["--channel=rc"], "rc"],
    [[], null],
  ] as const)("parses channel arguments %j", (args, expected) => {
    expect(parseChannel([...args])).toBe(expected);
  });

  it.each(["--channel=invalid", "--channel="])(
    "rejects invalid equals-form channel %s",
    async (flag) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      await cmdUpgrade([flag]);

      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining("Invalid --channel value"));
      expect(error).toHaveBeenCalledWith(expect.stringContaining("Choose beta, canary, or rc"));
    },
  );

  it.each(["invalid", undefined])(
    "rejects unsupported or missing channels (%s)",
    async (channel) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      await cmdUpgrade(channel === undefined ? ["--channel"] : ["--channel", channel]);

      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining("Invalid --channel value"));
      expect(error).toHaveBeenCalledWith(expect.stringContaining("Choose beta, canary, or rc"));
    },
  );

  it("rejects repeated --channel flags instead of silently using the first", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await cmdUpgrade(["--channel", "beta", "--channel", "invalid"]);

    expect(process.exitCode).toBe(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Use --channel only once"));
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Choose one channel"));
  });
});

describe("upgradeRestartReminder", () => {
  it("tells the user when the server still runs the previous version", () => {
    expect(upgradeRestartReminder("0.5.78", "0.5.79")).toBe(
      "The running server is still v0.5.78; restart it (or run `repoos restart`) to use v0.5.79.",
    );
  });

  it.each([null, "0.5.79"])("does not print a reminder for running version %s", (version) => {
    expect(upgradeRestartReminder(version, "0.5.79")).toBeNull();
  });
});

describe("releaseNotesToPrint", () => {
  it("returns the trimmed body when notes are present", () => {
    expect(releaseNotesToPrint("  Some real release notes.  \n")).toBe("Some real release notes.");
  });

  it("returns null for an empty body (a release cut with no notes)", () => {
    expect(releaseNotesToPrint("")).toBeNull();
  });

  it("returns null for whitespace-only body", () => {
    expect(releaseNotesToPrint("   \n\t  ")).toBeNull();
  });

  it("returns null when body is null (GitHub's shape for an unset release body)", () => {
    expect(releaseNotesToPrint(null)).toBeNull();
  });

  it("returns null when body is undefined (older cached release shape)", () => {
    expect(releaseNotesToPrint(undefined)).toBeNull();
  });

  it("preserves multi-line markdown content as-is", () => {
    const body = "## Highlights\n\n- Thing one\n- Thing two";
    expect(releaseNotesToPrint(body)).toBe(body);
  });
});

describe("packageManagerUpgrade", () => {
  it.each([
    [
      "/opt/homebrew/Cellar/repoos/0.5.47/libexec/node_modules/@repo-os/repoos/dist",
      { label: "Homebrew", command: "brew update && brew upgrade repo-os/tap/repoos" },
    ],
    [
      "/Users/nick/.local/share/mise/installs/npm-@repo-os-repoos/lib/node_modules/@repo-os/repoos/dist",
      { label: "mise", command: "mise upgrade npm:@repo-os/repoos" },
    ],
    [
      "/Users/nick/.bun/install/global/node_modules/@repo-os/repoos/dist",
      { label: "Bun", command: "bun update -g @repo-os/repoos" },
    ],
    [
      "/Users/nick/.local/share/pnpm/global/5/node_modules/@repo-os/repoos/dist",
      { label: "pnpm", command: "pnpm update -g @repo-os/repoos" },
    ],
    [
      "/usr/local/lib/node_modules/@repo-os/repoos/dist",
      { label: "npm", command: "npm update -g @repo-os/repoos" },
    ],
  ])("recognizes %s", (root, expected) => {
    expect(packageManagerUpgrade(root)).toEqual(expected);
  });

  it("leaves standalone and source paths alone", () => {
    expect(packageManagerUpgrade("/Users/nick/.repoos")).toBeNull();
    expect(packageManagerUpgrade("/Users/nick/code/repoos/dist")).toBeNull();
  });
});
