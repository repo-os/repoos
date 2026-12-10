/** Read-only screenshot prerequisites in the process context running the probe. */
export const MAC_CAPTURE_PROBE = String.raw`if [ "$(uname -s)" != Darwin ]; then echo REPOOS_MAC_PROBE:not-mac; exit 1; fi
console=$(stat -f%Su /dev/console 2>/dev/null)
user=$(id -un)
printf 'REPOOS_CONSOLE:%s\nREPOOS_USER:%s\n' "$console" "$user"
swift - <<'SWIFT'
import CoreGraphics
import Foundation
let session = CGSessionCopyCurrentDictionary() as? [String: Any]
if let locked = session?["CGSSessionScreenIsLocked"] as? Bool {
    print("REPOOS_LOCKED:\(locked ? "yes" : "no")")
} else { print("REPOOS_LOCKED:unknown") }
var count: UInt32 = 0
let error = CGGetActiveDisplayList(0, nil, &count)
print("REPOOS_DISPLAY:\(error == .success ? (count > 0 ? "yes" : "no") : "unknown")")
if #available(macOS 10.15, *) {
    print("REPOOS_PERMISSION:\(CGPreflightScreenCaptureAccess() ? "yes" : "no")")
} else { print("REPOOS_PERMISSION:unknown") }
SWIFT`;

export interface MacCaptureProbeResult {
  ready: boolean;
  checks: { name: string; status: "pass" | "fail" | "unknown"; detail: string }[];
}

export function parseMacCaptureProbe(output: string): MacCaptureProbeResult {
  const values = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^REPOOS_(CONSOLE|USER|LOCKED|DISPLAY|PERMISSION):([^\r\n]*)$/.exec(line);
    if (match) values.set(match[1]!, match[2]!);
  }
  const consoleUser = values.get("CONSOLE");
  const user = values.get("USER");
  const consoleStatus =
    !consoleUser || !user
      ? "unknown"
      : consoleUser === user && consoleUser !== "root" && consoleUser !== "loginwindow"
        ? "pass"
        : "fail";
  const status = (name: string, pass: string, fail: string): "pass" | "fail" | "unknown" =>
    values.get(name) === pass ? "pass" : values.get(name) === fail ? "fail" : "unknown";
  const checks: MacCaptureProbeResult["checks"] = [
    {
      name: "console account",
      status: consoleStatus,
      detail: "Sign in and unlock the runner account at the console.",
    },
    {
      name: "session unlocked",
      status: status("LOCKED", "no", "yes"),
      detail:
        "Unlock the runner's console session; run the probe in its GUI domain if the state is unknown.",
    },
    {
      name: "display",
      status: status("DISPLAY", "yes", "no"),
      detail:
        "Connect a display or approved display emulator and confirm it is active in Displays.",
    },
    {
      name: "screen recording",
      status: status("PERMISSION", "yes", "no"),
      detail:
        "Grant Screen & System Audio Recording to the actual capture helper in Privacy & Security, then restart it.",
    },
  ];
  return { ready: checks.every((check) => check.status === "pass"), checks };
}
