# RepoOS Hub for iPhone and Android

A privacy-first native shell (iOS + Android) for the RepoOS web UI, built with
Capacitor. It is a **private client**, not a directory or hosted service: the
list of your servers lives on-device only, and the app performs no scanning,
reporting, or central account. The optional **Find servers on my tailnet**
action asks one server you already trust for the RepoOS servers *it* can see;
the phone never probes the tailnet itself.

## What it is

- A native **server picker** (add / rename / reorder / select / delete) written
  in Vue + Vite. Hold a server row to lift and drag it into a new order; a tap
  opens the server and its ⋮ menu edits or deletes it.
- A **chromeless WebView** that loads the *existing* RepoOS web UI for the
  selected server — no tabs, no address/search bar. The RepoOS web app stays the
  primary UI; nothing is duplicated natively.
- Optional **device lock** (biometric or passcode) that gates reopening the app
  or a selected server, independent of each server's own sign-in.

## Architecture

See [`../docs/mobile-architecture.md`](../docs/mobile-architecture.md) for the
full security model, per-origin isolation guarantees, and WebView compatibility
notes (RepoOS email-OTP flow, Cloudflare Access limitations).

## Repo layout

```
mobile/
  src/           the native shell UI (picker + lock) — Vue 3 + TypeScript
  www/           build output (gitignored) served inside the shell + native WebViews
  ios/           generated iOS app (Swift + Capacitor runtime)
  android/       generated Android app (Kotlin + Capacitor runtime)
  capacitor.config.ts
```

## Build

### Automated tests

From the repository root, run `bun install --frozen-lockfile` and
`bun run test:mobile` for the Vitest business-logic and Vue component tests.
Run `bunx playwright install chromium` once, then `bun run test:mobile:browser`
for the browser HTTPS fixture checks. The test runner starts and stops its own
loopback-only fixture, which generates a temporary self-signed certificate
using OpenSSL. Its sign-in and session endpoints are test-only and do not use
an inbox or Cloudflare Access. Playwright accepts this certificate only in the
test context. Failure screenshots and traces go to `mobile/test-results/`.
The fixture is a small test double, not the production RepoOS server.

The Android Hub pull-request workflow runs both suites and the mobile build,
including its typecheck. The existing browser QA scripts in `mobile/scripts/`
exercise the picker and responsive layouts with Playwright; each script's
header describes the required local Vite server and command. These browser
checks do not validate a native WebView or device biometrics.

### Native test tiers

Native tests are a separate tier; Playwright device emulation is not a
substitute for running the Capacitor container:

| Tier | Runs | Command / trigger |
| --- | --- | --- |
| Fast local | Picker logic, Vue components | `bun run test:mobile` |
| Browser | HTTPS fixture sign-in and responsive shell | `bun run test:mobile:browser` |
| Android PR | Espresso WebView smoke test and Appium picker/back/URL checks on an emulator | GitHub Actions `Android Hub` |
| iOS nightly / release candidate | Appium shell and enrolled biometric success/failure checks on an iOS simulator | Scheduled `Android Hub` workflow or release tag |

For local Appium runs, build and sync the native project, start an emulator or
simulator, install the matching Appium driver, then set `HUB_PLATFORM` and
`HUB_APP_PATH` and run `bun run test:native` from `mobile/`. Android uses the
debug APK and the `uiautomator2` driver; iOS uses the simulator `.app` and
`xcuitest` driver. `HUB_DEVICE_NAME` and (on iOS) `HUB_PLATFORM_VERSION` can
select a specific simulator. Failed Appium cases save screenshots under
`mobile/test-results/native/`; the workflow also uploads Espresso reports.

The initial native suite exercises shell startup, picker access, local entry
management, Settings/back navigation, and rejection of `http:`, `file:`, and
`javascript:` addresses. The biometric success/failure scenario runs on the
iOS simulator, where the test enrolls its simulator biometric. Android skips
that scenario by default because CI does not enroll a fingerprint; set
`HUB_ANDROID_BIOMETRICS_ENROLLED=1` only on an emulator with a fingerprint
already enrolled.
The HTTPS fixture currently targets browser E2E only: its test certificate is
not installed as a trusted native-emulator CA. Consequently native auth
retention, two-origin cookie isolation, hostile-origin bridge denial and
unreachable-server reporting are not yet exercised by Appium. Biometric
success/failure also needs simulator enrollment controls and is not claimed by
these checks. No custom Swift WebView bridge exists in this app; the Android
Espresso smoke test checks the actual packaged WebView, while the
`@capacitor/inappbrowser` isolated-container boundary remains an explicit
native-security test gap rather than a browser-test claim.

### App icons

Regenerate the Android launcher icons, iOS AppIcon, and shared mobile dev icon
from the Hub's three-hexagon artwork with:

```bash
swift scripts/generate-app-icons.swift
```

The Android adaptive foreground keeps the complete mark inside the circle and
squircle safe area. The iOS output is opaque as required by App Store icons.

The web shell (`www/`) and native projects are independent of the repo's main
`src/` TypeScript build. From this directory:

```bash
bun install
bun run build        # typecheck + vite builds src/ -> www/
bun run sync         # copy www/ + plugins into ios/ and android/
bun run open:ios     # open Xcode (build + run on device/simulator)
bun run open:android # open Android Studio
```

`bun run add:ios` / `bun run add:android` regenerate the native projects (only
needed if you delete them; they are committed).

### Rapid local testing

From the repo root, `just build-android`, `just build-ios`, and
`just build-mobile` build install-ready artifacts end to end (bun install +
build + sync + native build) without opening Xcode or Android Studio:

```bash
just build-android  # -> mobile/android/app/build/outputs/apk/debug/app-debug.apk
just build-ios      # -> unsigned .app for the iOS Simulator (not a device .ipa)
just build-mobile   # both
```

`build-android` needs `openjdk@21` and the `android-commandlinetools` cask
(`brew install openjdk@21 && brew install --cask android-commandlinetools`).
`build-ios` needs the full Xcode.app installed (Command Line Tools alone
aren't enough) — see [justfile](../justfile) for exact requirements/errors.

### Release signing

The Android workflow builds and tests the debug variant. Release APKs are
signed and published from the maintainer's Mac with `just publish-hub-apk`.
Signing material stays outside the repository. Configure these environment
values or place them in `~/.config/repoos-hub/release-signing.env`:

```bash
export REPOOS_ANDROID_KEYSTORE_PATH="$HOME/.config/repoos-hub/release.keystore"
export REPOOS_ANDROID_KEYSTORE_PASSWORD='…'
export REPOOS_ANDROID_KEY_ALIAS='repoos-hub'
export REPOOS_ANDROID_KEY_PASSWORD='…'
export CLOUDFLARE_API_TOKEN='…'
export CLOUDFLARE_ACCOUNT_ID='…'
just publish-hub-apk
just publish-hub-apk --dry-run       # build and verify, upload nothing
```

The publisher builds with Gradle's configuration cache disabled, writes
`mobile/app-release.apk`, and uses `mobile/scripts/verify-release-apk.ts` to
compare the APK certificate with the configured keystore. It rejects
debuggable APKs and uploads the APK plus version/checksum metadata to the
`repoos-hub-downloads` R2 bucket. Cloudflare credentials are required only for
a real upload.

`versionName` comes from `REPOOS_APP_VERSION` (the release tag without `v`) or,
when unset, `mobile/package.json`. `versionCode` is derived from that semver as
`major * 10000 + minor * 100 + patch`, so successive releases install over the
previous app. `REPOOS_APP_VERSION_CODE` overrides it if a cut ever needs a
non-semver value.

### Deploy to a phone (Tailscale adb)

```bash
just deploy-phone          # build, install, launch debug APK on the configured phone
just deploy-phone --no-build   # install existing APK only
```

Debug builds install as **`org.repoos.mobile.dev`** (`.dev` suffix) with the launcher label **RepoOS Hub Dev** (`app/src/debug/res/values/strings.xml`) so they sit next to the release **RepoOS Hub** app. See [phone deploy notes](../docs/phone-deploy.md) for adb, Tailscale, Wireless debugging, and `~/.config/repoos-hub/phone`.

## Android SDK note

`@capacitor/inappbrowser` runs loaded servers in an isolated process so their
storage can't touch the shell's. That requires `minSdkVersion = 26` (set in
`android/variables.gradle`) — Android 8.0+. See the plugin's "LocalStorage
Isolation" docs for the API < 28 caveat.

## Privacy choices

- Server URLs + display names are stored in `@capacitor/preferences`
  (UserDefaults / SharedPreferences), never sent anywhere, never backed up to
  cloud (`android:allowBackup="false"`).
- **Find servers on my tailnet** sends one authenticated request to a server
  you already saved. That server does the Tailscale discovery, probes peers on
  a tailnet-bound machine listener, and uses SSH only for older RepoOS servers; the phone
  never scans or broadcasts. Discovery results are not reported anywhere, and
  only the rows you pick are saved.
- Server auth cookies live in the isolated InAppBrowser WebView container,
  keyed by origin — they persist across app launches like a browser session,
  and are never readable by the shell.
- Server content is loaded only over HTTPS and only in an isolated WebView with
  no Capacitor bridge, so it cannot call privileged native APIs.
