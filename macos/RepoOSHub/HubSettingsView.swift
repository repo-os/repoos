import AppKit
import SwiftUI

/// Opens the Hub's single app-level settings window without depending on
/// SwiftUI's responder-chain settings actions, which are not installed for
/// this app on macOS 13.
enum HubSettingsOpener {
    static func open(appState: HubAppState) {
        HubSettingsWindowController.shared.show(appState: appState)
    }
}

/// A persistent native window gives both the toolbar and Command-, a reliable
/// macOS 13-compatible target. It deliberately hosts the same view and shared
/// application state as the main window, so it is the only app-level settings
/// surface rather than a duplicate preferences store.
final class HubSettingsWindowController: NSWindowController {
    static let shared = HubSettingsWindowController()

    private init() {
        super.init(window: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("HubSettingsWindowController does not support storyboard initialization")
    }

    func show(appState: HubAppState) {
        if window == nil {
            let content = HubSettingsView().environmentObject(appState)
            let window = NSWindow(contentViewController: NSHostingController(rootView: content))
            window.title = "RepoOS Hub Settings"
            window.styleMask = [.titled, .closable, .miniaturizable]
            window.isReleasedWhenClosed = false
            window.setContentSize(NSSize(width: 520, height: 540))
            window.center()
            self.window = window
        }

        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
}

struct HubAppVersionInfo {
    var shortVersion: String
    var build: String
    var commit: String
    var commitDate: Date?

    static func current(bundle: Bundle = .main, now: Date = Date()) -> HubAppVersionInfo {
        let version = (bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let build = (bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let commit = (bundle.object(forInfoDictionaryKey: "RepoOSBuildCommit") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let rawDate = (bundle.object(forInfoDictionaryKey: "RepoOSBuildCommitDate") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let formatter = ISO8601DateFormatter()
        let date = rawDate.flatMap { $0.isEmpty || $0 == "Unknown" ? nil : formatter.date(from: $0) }
        return HubAppVersionInfo(
            shortVersion: version.flatMap { $0.isEmpty ? nil : $0 } ?? "Unknown",
            build: build.flatMap { $0.isEmpty ? nil : $0 } ?? "Unknown",
            commit: commit.flatMap { $0.isEmpty ? nil : $0 } ?? "Unknown",
            commitDate: date
        )
    }

    var displayText: String { "Version \(shortVersion) (\(build))" }

    func buildDateText(now: Date = Date(), locale: Locale = .current, timeZone: TimeZone = .current) -> String {
        guard let commitDate else { return "Unknown" }
        let dateFormatter = DateFormatter()
        dateFormatter.locale = locale
        dateFormatter.timeZone = timeZone
        dateFormatter.dateStyle = .medium
        dateFormatter.timeStyle = .short
        let relativeFormatter = RelativeDateTimeFormatter()
        relativeFormatter.locale = locale
        relativeFormatter.unitsStyle = .full
        return "\(dateFormatter.string(from: commitDate)) · \(relativeFormatter.localizedString(for: commitDate, relativeTo: now))"
    }
}

/// The Hub's one app-level settings surface. Per-server settings stay in the
/// sidebar context menu's Notifications sheet; this window owns only app-wide
/// preferences: appearance, updates, global notifications, and about.
struct HubSettingsView: View {
    @EnvironmentObject private var appState: HubAppState
    @State private var updateResult: HubUpdateResult = .notChecked
    @State private var isChecking = false
    // @State (not a plain stored property): the checker — and its six-hour
    // cache — must survive SwiftUI rebuilding this view value on every
    // appearance change and keystroke elsewhere.
    @State private var updateChecker = HubUpdateChecker()
    private static let versionInfo = HubAppVersionInfo.current()

    var body: some View {
        Form {
            Section("Appearance") {
                Picker("Hub theme", selection: appearanceBinding) {
                    ForEach(HubAppAppearance.allCases, id: \.self) { appearance in
                        Text(appearance.displayName).tag(appearance)
                    }
                }
                .pickerStyle(.segmented)
                .accessibilityLabel("Hub appearance")
                Text("Applies to the Hub shell only. Each server\u{2019}s web UI keeps its own theme.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("Server navigation") {
                Picker("Layout", selection: navigationLayoutBinding) {
                    ForEach(HubServerNavigationLayout.allCases, id: \.self) { layout in
                        Text(layout.displayName).tag(layout)
                    }
                }
                .pickerStyle(.segmented)
                .accessibilityLabel("Server navigation layout")
                Text("Sidebar is the vertical server list. Tabs is one horizontal row of servers, shared with the window controls. Switching keeps the selected server and its open page.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("Version") {
                LabeledContent("Installed", value: Self.versionInfo.displayText)
                LabeledContent("Commit", value: Self.versionInfo.commit)
                LabeledContent("Built", value: Self.versionInfo.buildDateText())
                HStack {
                    Button(isChecking ? "Checking…" : "Check for Updates") {
                        checkForUpdates()
                    }
                    .disabled(isChecking)
                    // The direct download is offered only when the latest
                    // release actually ships the DMG asset; otherwise the
                    // releases page is the honest destination.
                    if let downloadURL = updateResult.downloadURL {
                        Button("Download update") {
                            NSWorkspace.shared.open(downloadURL)
                        }
                    }
                    if case .available = updateResult {
                        Button("View releases") {
                            NSWorkspace.shared.open(HubUpdateCheck.releasesURL)
                        }
                    }
                }
                Text(updateResult.statusText)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                if case .available = updateResult {
                    Text("The Hub never installs updates itself. Download the DMG and replace the app by hand; your servers and preferences are preserved.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            Section("Notifications") {
                Toggle("Native notifications", isOn: globalNotificationsBinding)
                Toggle("Dock badge total", isOn: dockBadgeBinding)
                Text("Per-server attention, search, and pairing stay in each server\u{2019}s Notifications sheet.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("About") {
                Text("RepoOS Hub for Mac — one desktop place for your RepoOS servers.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .padding()
        .frame(width: 480)
        .preferredColorScheme(appState.hubGlobalPreferences.appearance.colorScheme)
        .onAppear {
            // Show a fresh cached outcome immediately. If none is available,
            // check quietly; failures are not cached and remain retryable.
            Task { @MainActor in
                if case .notChecked = updateResult {
                    if let cached = await updateChecker.cachedResult() {
                        updateResult = cached
                    } else {
                        checkForUpdates()
                    }
                }
            }
        }
    }

    private var navigationLayoutBinding: Binding<HubServerNavigationLayout> {
        Binding(
            get: { appState.hubGlobalPreferences.navigationLayout },
            set: { appState.updateServerNavigationLayout($0) }
        )
    }

    private var appearanceBinding: Binding<HubAppAppearance> {
        Binding(
            get: { appState.hubGlobalPreferences.appearance },
            set: { appState.updateHubAppearance($0) }
        )
    }

    private var globalNotificationsBinding: Binding<Bool> {
        Binding(
            get: { appState.hubGlobalPreferences.notificationsEnabled },
            set: { appState.updateHubGlobalPreferences(notificationsEnabled: $0, dockBadgeEnabled: nil) }
        )
    }

    private var dockBadgeBinding: Binding<Bool> {
        Binding(
            get: { appState.hubGlobalPreferences.dockBadgeEnabled },
            set: { appState.updateHubGlobalPreferences(notificationsEnabled: nil, dockBadgeEnabled: $0) }
        )
    }

    private func checkForUpdates() {
        guard !isChecking else { return }
        isChecking = true
        updateResult = .checking
        let current = Self.versionInfo.shortVersion == "Unknown" ? nil : Self.versionInfo.shortVersion
        Task { @MainActor in
            let result = await updateChecker.check(currentVersion: current, force: true)
            updateResult = result
            isChecking = false
        }
    }
}
