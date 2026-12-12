# UI evidence on a remote Mac

A Mac reachable over SSH does not necessarily have a usable desktop. An SSH
login is not a console login, and a Mac without an active display may have no
pixels for `screencapture` to capture. Screen Recording permission is also
specific to the capturing application and its execution context.

## Choose evidence

- **Mac runner with a desktop:** use a running-app capture for real window
  behaviour. Set up the desktop below and verify the resulting image, not just
  the exit status.
- **Headless Mac runner:** render views in tests and label the images **offscreen
  render**; include the test command and results. This demonstrates the rendered
  view at the chosen size, not actual window sizing, focus, animations or input.
  AppKit rendering may still require a window-server connection.
- **iOS Simulator:** boot, open the app and run `xcrun simctl io YOUR-SIMULATOR-UDID screenshot screenshot.png`
  with the agreed owned device UDID, all inside ONE `ios-sim run sh -c '...'` session
  so the lock is held throughout and never requested twice.
  Coordinate exclusive use as described in the [shared iOS host guide](shared-ios-host.md). Label the device,
  OS and state. This does not prove Mac window behaviour.
- **Owner's Mac:** when the missing behaviour needs a real window, ask the owner
  to capture it on a Mac with a display and attach the image with its build,
  state and capture date. Do not claim a remote capture was successful.

A task that explicitly requires real window behaviour still needs that evidence
or a human-approved scope change. An offscreen image is not a screenshot of a
running window.

## Set up a desktop runner

The owner or administrator must do these steps on the runner; agents must not
change login, lock or privacy settings themselves. Menu names vary by macOS
release.

1. Connect a display or compatible HDMI dummy plug, or install an approved
   virtual-display solution. Verify that macOS detects an active display in
   System Settings → Displays. A display emulator is hardware or software the
   owner must provide; RepoOS does not install one.
2. Sign in at the console as the account that runs captures, and unlock its
   session. If the owner chooses automatic login, configure it under System
   Settings → Users & Groups → Automatically log in as. This may require an
   administrator password and may be unavailable under FileVault or an
   organization's policy. Decide whether automatic login is appropriate for the
   machine's physical security.
3. In Lock Screen and Energy settings, choose the display sleep, lock and sleep
   policy appropriate for an unattended runner. Changing protected settings may
   require an administrator password. Keep the machine physically secured and
   follow the organization's policy; do not disable protections automatically.
4. Launch the actual capture helper in that user's GUI session, for example
   with a user LaunchAgent. An SSH shell alone is not the user's GUI session.
   Grant that exact helper Screen & System Audio Recording access in System
   Settings → Privacy & Security, then restart it if prompted. Unlocking the
   settings may require an administrator password. Managed Macs can use an
   organization-approved privacy profile where supported; verify the effective
   permission rather than assuming deployment grants it.
5. Run a capture using the same helper and identity that automation will use.
   Inspect the PNG for the intended window and content. Recheck after changing
   the helper, executable location, account, display, or macOS privacy policy.

Useful read-only clues include `stat -f%Su /dev/console`, `who`,
`ioreg -n Root -d1 | grep CGSSessionScreenIsLocked`, and
`system_profiler SPDisplaysDataType`. These are diagnostic clues, not a complete
capability check: an absent lock key or reported display does not prove that the
capture process has access. A failed `screencapture` likewise does not identify
which prerequisite failed. Do not repeatedly retry a known headless runner;
record the failure and choose an alternative above.

## Offscreen SwiftUI recipe

In a macOS test target, render the view on the main actor at a known size, save
the PNG as a test artifact, and assert properties in tests separately. For
macOS 13 or later, the essential SwiftUI pattern is:

```swift
import SwiftUI
import AppKit

@MainActor
func renderPNG<V: View>(_ view: V, size: CGSize, to url: URL) throws {
    let renderer = ImageRenderer(content: view.frame(width: size.width, height: size.height))
    renderer.proposedSize = ProposedViewSize(size)
    guard let image = renderer.nsImage,
          let tiff = image.tiffRepresentation,
          let bitmap = NSBitmapImageRep(data: tiff),
          let png = bitmap.representation(using: .png, properties: [:]) else {
        throw CocoaError(.fileWriteUnknown)
    }
    try png.write(to: url)
}
```

Supply deterministic data, appearance, scale and dimensions; record them with
the artifact. For an AppKit view, size and lay it out, use
`bitmapImageRepForCachingDisplay(in:)` and `cacheDisplay(in:to:)`, then encode
the bitmap as PNG. Some views require a window server or a host window even
when rendered offscreen. Confirm this on the actual runner; this recipe does not
establish that a particular app or view supports offscreen rendering.

Run `repoos runners capture-check <configured-host>` to probe the configured
host. It checks the console account, session lock state, active displays and
Screen Recording preflight in the SSH probe's process context. Unknown is not
ready. Permission and session results do not prove the actual helper can
capture: verify that helper in its GUI session as described above. With `--json`
the checks are machine-readable; a failed or unknown check exits nonzero.

The reproducible example at `examples/mac-offscreen/render.swift` renders a
simple SwiftUI view; `examples/mac-offscreen/swiftui.png` is the result produced
on a Mac during development. Run the command in the source file with an output
path to reproduce it. This example is not a JaiNotes view or evidence of a
remote runner's capabilities.
