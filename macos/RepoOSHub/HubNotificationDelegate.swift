import Foundation
import UserNotifications
import AppKit

@MainActor
final class HubNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    var onOpenNavigation: ((UUID, String) -> Void)?
    var onOpenUpdateSettings: (() -> Void)?

    func notifyUpdateAvailable(version: String, notificationsEnabled: Bool) async {
        guard notificationsEnabled else { return }
        let defaults = UserDefaults.standard
        let key = "RepoOSHub.lastNotifiedUpdateVersion"
        guard HubUpdateNotificationPolicy.shouldNotify(version: version, lastNotifiedVersion: defaults.string(forKey: key)) else { return }
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }

        let content = UNMutableNotificationContent()
        content.title = "RepoOS Hub update available"
        content.body = "Version \(version) is ready to download."
        content.sound = .default
        content.userInfo = ["hubUpdate": true]
        let request = UNNotificationRequest(identifier: "repoos-hub-update-\(version)", content: content, trigger: nil)
        do {
            try await center.add(request)
            defaults.set(version, forKey: key)
        } catch {
            // A failed delivery is retried on the next scheduled check.
        }
    }

    func requestAuthorizationIfNeeded() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        let info = response.notification.request.content.userInfo
        if info["hubUpdate"] as? Bool == true {
            onOpenUpdateSettings?()
            return
        }
        guard let serverRaw = info["serverID"] as? String,
              let serverID = UUID(uuidString: serverRaw),
              let path = info["path"] as? String
        else { return }
        onOpenNavigation?(serverID, path)
    }
}

/// Starts an asynchronous launch check and checks again daily. The wake observer
/// catches up promptly after sleep without keeping the machine awake.
@MainActor
final class HubUpdateScheduler {
    private let appState: HubAppState
    private let notificationDelegate: HubNotificationDelegate
    private let defaults: UserDefaults
    private var wakeObserver: NSObjectProtocol?
    private var loop: Task<Void, Never>?
    private let lastCheckKey = "RepoOSHub.lastAutomaticUpdateCheck"

    init(appState: HubAppState, notificationDelegate: HubNotificationDelegate, defaults: UserDefaults = .standard) {
        self.appState = appState
        self.notificationDelegate = notificationDelegate
        self.defaults = defaults
    }

    func start() {
        guard loop == nil else { return }
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in await self?.checkIfOverdue() }
        }
        loop = Task { @MainActor [weak self] in
            guard let self else { return }
            try? await Task.sleep(nanoseconds: UInt64(HubUpdateSchedule.launchDelay * 1_000_000_000))
            await self.checkIfOverdue()
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(HubUpdateSchedule.interval * 1_000_000_000))
                await self.checkIfOverdue()
            }
        }
    }

    private func checkIfOverdue() async {
        let last = defaults.object(forKey: lastCheckKey) as? Date
        guard HubUpdateSchedule.isOverdue(lastCheck: last, now: Date()) else { return }
        // Persist the attempt time even on failure so offline launches retry
        // on the next day rather than spinning against the release endpoint.
        defaults.set(Date(), forKey: lastCheckKey)
        let result = await appState.checkHubUpdates()
        if case .available(_, let version, _) = result {
            await notificationDelegate.notifyUpdateAvailable(
                version: version,
                notificationsEnabled: appState.hubGlobalPreferences.notificationsEnabled
            )
        }
    }

    deinit {
        loop?.cancel()
        if let wakeObserver { NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver) }
    }
}
