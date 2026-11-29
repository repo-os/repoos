import Foundation
import SwiftUI

@MainActor
final class HubAppState: ObservableObject {
    @Published private(set) var entries: [ServerEntry] = []
    @Published var selectedServerID: UUID?
    @Published var editorSheet: ServerEditorSheetModel?
    @Published var lastConnectionMessage: String?
    @Published private(set) var isPerformingHealthCheck = false
    @Published var isCommandPalettePresented = false
    @Published var pinTaskContextServerID: UUID?
    @Published private(set) var workspaceNavigation = WorkspaceNavigationSnapshot.placeholder
    @Published private(set) var workspaceWebContentHasKeyboardFocus = false
    @Published private(set) var pendingNavigationRequest: HubNavigationRequest?
    @Published private(set) var retainedWorkspaceServerIDs = Set<UUID>()
    @Published private(set) var runtimeInfoByServerID: [UUID: ServerRuntimeInfo] = [:]
    @Published var attentionSettingsServerID: UUID?
    @Published private(set) var hubGlobalPreferences: HubGlobalPreferences = .default
    @Published private(set) var hubUpdateResult: HubUpdateResult = .notChecked
    @Published var serviceActionMessage: String?

    private let store: ServerRegistryStore
    private let healthChecker: HealthChecking
    let attentionCoordinator: HubAttentionCoordinator
    let crossServerTaskSearch: HubCrossServerTaskSearchEngine
    let hubUpdateChecker = HubUpdateChecker()
    private var document = ServerRegistryDocument()
    private var volatileHealthByServerID: [UUID: VolatileServerHealth] = [:]
    private(set) var workspaceResidencyLRU: [UUID] = []
    private var workspaceResidencyPressure: HubWorkspaceWebViewResidency.MemoryPressureLevel?

    private struct VolatileServerHealth {
        let health: HealthState
        let checkedAt: Date?
        let name: String
        let repositoryName: String?
        let localProjectPath: String?

        func applying(to entry: ServerEntry) -> ServerEntry {
            var entry = entry
            entry.lastHealth = health
            entry.lastHealthAt = checkedAt
            entry.name = name
            entry.repositoryName = repositoryName
            entry.localProjectPath = localProjectPath
            return entry
        }
    }

    init(
        store: ServerRegistryStore,
        healthChecker: HealthChecking,
        attentionCoordinator: HubAttentionCoordinator,
        crossServerTaskSearch: HubCrossServerTaskSearchEngine? = nil
    ) {
        self.store = store
        self.healthChecker = healthChecker
        self.attentionCoordinator = attentionCoordinator
        self.crossServerTaskSearch = crossServerTaskSearch ?? HubCrossServerTaskSearchEngine()
        self.attentionCoordinator.onSnapshotsUpdated = { [weak self] in
            self?.objectWillChange.send()
        }
        reloadFromDisk()
    }

    convenience init() {
        let directory = ServerRegistryStore.applicationSupportDirectory()
        let coordinator = HubAttentionCoordinator()
        self.init(
            store: ServerRegistryStore(directoryURL: directory),
            healthChecker: RepoOSHealthChecker(),
            attentionCoordinator: coordinator
        )
        Task { await refreshAllHealth() }
    }

    func checkHubUpdates(force: Bool = false) async -> HubUpdateResult {
        let version = HubAppVersionInfo.current().shortVersion
        let result = await hubUpdateChecker.check(
            currentVersion: version == "Unknown" ? nil : version,
            force: force
        )
        if case .couldNotCheck = result {
            // Keep a prior available result visible through transient failures.
            if case .available = hubUpdateResult { return hubUpdateResult }
        }
        hubUpdateResult = result
        return result
    }

    func setHubUpdateChecking() { hubUpdateResult = .checking }

    func attentionSnapshot(for serverID: UUID) -> ServerAttentionSnapshot? {
        attentionCoordinator.snapshots[serverID]
    }

    var selectedEntry: ServerEntry? {
        guard let selectedServerID else { return nil }
        return entries.first { $0.id == selectedServerID }
    }

    /// Workspaces in the LRU working set stay mounted so their WKWebViews keep page
    /// state; evicted servers reload on return (cookies persist on disk).
    var retainedWorkspaceEntries: [ServerEntry] {
        entries.filter { retainedWorkspaceServerIDs.contains($0.id) }
    }

    func runtimeInfo(for serverID: UUID) -> ServerRuntimeInfo? {
        runtimeInfoByServerID[serverID]
    }

    var pinnedEntries: [ServerEntry] {
        entries.filter(\.isPinned).sorted(by: entrySort)
    }

    var serverRecents: [ServerRecentMetadata] {
        document.serverRecents
    }

    var pinnedTaskContexts: [PinnedTaskContext] {
        document.pinnedTaskContexts
    }

    var pinnedTaskContextsForSidebar: [PinnedTaskContext] {
        document.pinnedTaskContexts.sorted { $0.pinnedAt > $1.pinnedAt }
    }

    var groupedEntries: [(title: String, entries: [ServerEntry])] {
        let unpinned = entries.filter { !$0.isPinned }
        let grouped = Dictionary(grouping: unpinned) { entry in
            let name = entry.groupName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return name.isEmpty ? "" : name
        }
        let keys = grouped.keys.sorted { lhs, rhs in
            if lhs.isEmpty { return false }
            if rhs.isEmpty { return true }
            return lhs.localizedCaseInsensitiveCompare(rhs) == .orderedAscending
        }
        return keys.map { key in
            let title = key.isEmpty ? "Servers" : key
            let items = (grouped[key] ?? []).sorted(by: entrySort)
            return (title, items)
        }
    }

    func reloadFromDisk() {
        do {
            document = try store.load()
            volatileHealthByServerID.removeAll()
            publishEntries()
            if let last = document.lastSelectedServerID, entries.contains(where: { $0.id == last }) {
                selectedServerID = last
            } else {
                selectedServerID = entries.first?.id
            }
            if let selectedServerID {
                retainedWorkspaceServerIDs = [selectedServerID]
                workspaceResidencyLRU = [selectedServerID]
            } else {
                retainedWorkspaceServerIDs = []
                workspaceResidencyLRU = []
            }
            workspaceResidencyPressure = nil
            pruneOrphanNavigationMetadata()
            hubGlobalPreferences = document.hubGlobalPreferences
            restorePendingRouteForSelectedServer()
            syncAttentionCoordinator()
            crossServerTaskSearch.configure(entries: entries)
        } catch {
            // Keep the unreadable file on disk. Otherwise the empty document below
            // would be saved over it on the next change. If the file can't be moved
            // aside, the store blocks saves, so the empty document is never written.
            document = ServerRegistryDocument()
            volatileHealthByServerID.removeAll()
            entries = []
            selectedServerID = nil
            do {
                let setAside = try store.setAsideUnreadableRegistry()
                lastConnectionMessage = setAside.map {
                    "Your saved server list couldn't be read, so it was moved to \($0). Add your servers again."
                } ?? "Your saved server list couldn't be read. Add your servers again."
            } catch {
                lastConnectionMessage = "Your saved server list couldn't be read or moved aside, so changes are paused. "
                    + "Check the servers.json file in the Hub's Application Support folder."
            }
        }
    }

    func selectServer(_ id: UUID?) {
        guard selectedServerID != id else { return }
        let previousServerID = selectedServerID
        if let previousServerID {
            NotificationCenter.default.post(
                name: .hubWebReadAccentColor,
                object: nil,
                userInfo: HubWebNavigationCommand.userInfo(serverID: previousServerID)
            )
        }
        selectedServerID = id
        document.lastSelectedServerID = id
        workspaceNavigation = .placeholder
        workspaceWebContentHasKeyboardFocus = false
        if let id {
            noteWorkspaceUsed(id)
        }
        persistQuietly()
        restorePendingRouteForSelectedServer()
        attentionCoordinator.setSelectedServerID(id)
        syncAttentionCoordinator()
        if let id {
            Task { await refreshHealth(for: id) }
        }
    }

    func presentAttentionSettings(for entry: ServerEntry) {
        attentionSettingsServerID = entry.id
    }

    func dismissAttentionSettingsSheet() {
        attentionSettingsServerID = nil
    }

    func saveHubCapability(for entry: ServerEntry, token: String) throws {
        try attentionCoordinator.saveCapabilityToken(serverID: entry.id, origin: entry.originString, token: token)
        syncAttentionCoordinator()
    }

    func removeHubCapability(for entry: ServerEntry) {
        attentionCoordinator.deleteCapabilityToken(serverID: entry.id, origin: entry.originString)
        syncAttentionCoordinator()
    }

    func updateAttentionPreferences(
        for serverID: UUID,
        aggregationEnabled: Bool,
        notifyReviewReady: Bool,
        notifyNeedsInput: Bool,
        notifyActiveAgents: Bool,
        crossServerTaskSearchEnabled: Bool
    ) {
        guard let index = document.entries.firstIndex(where: { $0.id == serverID }) else { return }
        document.entries[index].attentionAggregationEnabled = aggregationEnabled
        document.entries[index].notifyReviewReady = notifyReviewReady
        document.entries[index].notifyNeedsInput = notifyNeedsInput
        document.entries[index].notifyActiveAgents = notifyActiveAgents
        document.entries[index].crossServerTaskSearchEnabled = crossServerTaskSearchEnabled
        document.entries[index].updatedAt = Date()
        publishEntries()
        try? store.save(document)
        syncAttentionCoordinator()
        crossServerTaskSearch.configure(entries: entries)
    }

    func updateHubGlobalPreferences(notificationsEnabled: Bool?, dockBadgeEnabled: Bool?, appearance: HubAppAppearance? = nil) {
        if let notificationsEnabled {
            document.hubGlobalPreferences.notificationsEnabled = notificationsEnabled
        }
        if let dockBadgeEnabled {
            document.hubGlobalPreferences.dockBadgeEnabled = dockBadgeEnabled
        }
        if let appearance {
            document.hubGlobalPreferences.appearance = appearance
        }
        hubGlobalPreferences = document.hubGlobalPreferences
        try? store.save(document)
        syncAttentionCoordinator()
    }

    func updateHubAppearance(_ appearance: HubAppAppearance) {
        updateHubGlobalPreferences(notificationsEnabled: nil, dockBadgeEnabled: nil, appearance: appearance)
    }

    func updateServerNavigationLayout(_ layout: HubServerNavigationLayout) {
        guard document.hubGlobalPreferences.navigationLayout != layout else { return }
        document.hubGlobalPreferences.navigationLayout = layout
        publishHubPreferences()
    }

    var visibleServerTabEntries: [ServerEntry] {
        let ids = HubServerTabOrder.visibleServerIDs(
            entries: entries,
            preferredOrder: hubGlobalPreferences.serverTabOrder,
            hiddenIDs: hubGlobalPreferences.hiddenServerTabIDs
        )
        let byID = entries.indexedByID()
        return ids.compactMap { byID[$0] }
    }

    func hideServerTab(_ id: UUID) {
        guard entries.contains(where: { $0.id == id }) else { return }
        var hidden = document.hubGlobalPreferences.hiddenServerTabIDs
        if !hidden.contains(id) {
            hidden.append(id)
        }
        document.hubGlobalPreferences.hiddenServerTabIDs = hidden
        publishHubPreferences()
        let next = HubServerTabOrder.selectionAfterHide(
            selected: selectedServerID,
            hiddenID: id,
            remainingVisible: visibleServerTabEntries.map(\.id)
        )
        if next != selectedServerID {
            selectServer(next)
        }
    }

    func showServerTab(_ id: UUID) {
        guard entries.contains(where: { $0.id == id }) else { return }
        document.hubGlobalPreferences.hiddenServerTabIDs.removeAll { $0 == id }
        if !document.hubGlobalPreferences.serverTabOrder.contains(id) {
            document.hubGlobalPreferences.serverTabOrder.append(id)
        }
        publishHubPreferences()
        selectServer(id)
    }

    func moveServerTab(source: UUID, to target: UUID) {
        document.hubGlobalPreferences.serverTabOrder = HubServerTabOrder.move(
            entries: entries,
            preferredOrder: document.hubGlobalPreferences.serverTabOrder,
            hiddenIDs: document.hubGlobalPreferences.hiddenServerTabIDs,
            source: source,
            to: target
        )
        publishHubPreferences()
    }

    func selectAdjacentVisibleTab(forward: Bool) {
        guard hubGlobalPreferences.navigationLayout == .tabs else { return }
        let ids = visibleServerTabEntries.map(\.id)
        guard let next = HubServerTabOrder.adjacent(visible: ids, selected: selectedServerID, forward: forward) else { return }
        selectServer(next)
    }

    func selectVisibleTab(shortcutIndex: Int) {
        guard hubGlobalPreferences.navigationLayout == .tabs else { return }
        let ids = visibleServerTabEntries.map(\.id)
        guard ids.indices.contains(shortcutIndex) else { return }
        selectServer(ids[shortcutIndex])
    }

    private func publishHubPreferences() {
        hubGlobalPreferences = document.hubGlobalPreferences
        try? store.save(document)
    }

    func handleHubNotificationOpen(serverID: UUID, path: String) {
        selectServer(serverID)
        requestNavigation(serverID: serverID, path: path)
    }

    func presentPinTaskContext(for entry: ServerEntry) {
        pinTaskContextServerID = entry.id
    }

    func dismissPinTaskContextSheet() {
        pinTaskContextServerID = nil
    }

    func presentCommandPalette() {
        isCommandPalettePresented = true
        crossServerTaskSearch.configure(entries: entries)
    }

    func dismissCommandPalette() {
        isCommandPalettePresented = false
        crossServerTaskSearch.cancel()
    }

    func performCommandPaletteAction(_ action: CommandPaletteAction) {
        switch action {
        case .selectServer(let id):
            selectServer(id)
        case .openRecent(let serverID, let path):
            selectServer(serverID)
            requestNavigation(serverID: serverID, path: path)
        case .openPinned(let pin):
            selectServer(pin.serverID)
            requestNavigation(serverID: pin.serverID, path: pin.routePath)
        case .openRemoteTask(let serverID, let path):
            selectServer(serverID)
            requestNavigation(serverID: serverID, path: path)
        case .addServer:
            presentAddServer()
        }
    }

    func requestNavigation(serverID: UUID, path: String) {
        let normalized = HubRecentsRetention.normalizeRoutePath(path)
        guard !normalized.isEmpty else { return }
        recordRouteVisit(serverID: serverID, path: normalized, title: nil)
        pendingNavigationRequest = HubNavigationRequest(serverID: serverID, path: normalized)
        NotificationCenter.default.post(
            name: .hubWebNavigationNavigate,
            object: nil,
            userInfo: HubWebNavigationCommand.userInfo(serverID: serverID, path: normalized)
        )
    }

    func recordRouteVisit(serverID: UUID, path: String, title: String?) {
        let normalized = HubRecentsRetention.normalizeRoutePath(path)
        guard !normalized.isEmpty else { return }
        var meta = document.serverRecents.first { $0.serverID == serverID }
            ?? ServerRecentMetadata(serverID: serverID)
        meta = HubRecentsRetention.recordVisit(
            path: normalized,
            title: title,
            visitedAt: Date(),
            metadata: meta
        )
        upsertRecentMetadata(meta)
        persistQuietly()
    }

    func pinTaskContext(
        serverID: UUID,
        taskIdentifier: String,
        routePath: String,
        label: String
    ) {
        let normalizedPath = HubRecentsRetention.normalizeRoutePath(routePath)
        let trimmedLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedTask = taskIdentifier.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedPath.isEmpty, !trimmedLabel.isEmpty, !trimmedTask.isEmpty else { return }

        document.pinnedTaskContexts.removeAll {
            $0.serverID == serverID && $0.taskIdentifier == trimmedTask
        }
        document.pinnedTaskContexts.append(
            PinnedTaskContext(
                serverID: serverID,
                taskIdentifier: trimmedTask,
                routePath: normalizedPath,
                label: trimmedLabel
            )
        )
        try? store.save(document)
    }

    /// Resolves a user-entered task number through the server, then stores a
    /// local shortcut with the canonical task route and the task's actual title.
    func pinTask(serverID: UUID, taskNumber: String) async -> String? {
        guard let identifier = Self.normalizedTaskIdentifier(taskNumber) else {
            return "Enter a task number, such as 1 or 0001."
        }
        guard let entry = entries.first(where: { $0.id == serverID }),
              let origin = entry.originURL
        else {
            return "This server is no longer available."
        }

        let token = HubCapabilityKeychainStore.shared.loadToken(serverID: entry.id, origin: entry.originString)
        guard token != nil || HubAccessPolicy.permitsLoopbackWithoutCapability(origin) else {
            return "Pair this remote server in Notifications before pinning its tasks."
        }

        let result = await HubTaskSearchClient().searchTasks(origin: origin, token: token, query: identifier)
        guard case .success(let payload) = result else {
            return "Could not look up task #\(identifier). Check that the server is online."
        }
        guard let task = payload.results.first(where: {
            Self.normalizedTaskIdentifier($0.id) == identifier
        }) else {
            return "Task #\(identifier) was not found on this server."
        }

        pinTaskContext(
            serverID: serverID,
            taskIdentifier: identifier,
            routePath: task.routePath,
            label: task.title
        )
        return nil
    }

    nonisolated static func normalizedTaskIdentifier(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "#", with: "")
        guard !trimmed.isEmpty, trimmed.allSatisfy(\.isNumber), let number = Int(trimmed), number > 0 else {
            return nil
        }
        return String(format: "%04d", number)
    }

    func unpinTaskContext(_ context: PinnedTaskContext) {
        document.pinnedTaskContexts.removeAll { $0.id == context.id }
        try? store.save(document)
    }

    func updateWorkspaceNavigation(_ snapshot: WorkspaceNavigationSnapshot) {
        guard workspaceNavigation != snapshot else { return }
        workspaceNavigation = snapshot
    }

    func workspaceGoBack() {
        guard workspaceNavigation.canGoBack, let selectedServerID else { return }
        NotificationCenter.default.post(
            name: .hubWebNavigationBack,
            object: nil,
            userInfo: HubWebNavigationCommand.userInfo(serverID: selectedServerID)
        )
    }

    func workspaceGoForward() {
        guard workspaceNavigation.canGoForward, let selectedServerID else { return }
        NotificationCenter.default.post(
            name: .hubWebNavigationForward,
            object: nil,
            userInfo: HubWebNavigationCommand.userInfo(serverID: selectedServerID)
        )
    }

    func workspaceReload() {
        if workspaceNavigation.hasEmbeddedWebContent, let selectedServerID {
            NotificationCenter.default.post(
                name: .hubWebNavigationReload,
                object: nil,
                userInfo: HubWebNavigationCommand.userInfo(serverID: selectedServerID)
            )
        } else if let id = selectedServerID {
            Task { await refreshHealth(for: id) }
        }
    }

    var workspaceCanUseFind: Bool {
        workspaceNavigation.hasEmbeddedWebContent
            && workspaceWebContentHasKeyboardFocus
            && selectedServerID != nil
    }

    func setWorkspaceWebContentHasKeyboardFocus(_ focused: Bool) {
        guard workspaceWebContentHasKeyboardFocus != focused else { return }
        workspaceWebContentHasKeyboardFocus = focused
    }

    func workspacePresentFind() {
        guard workspaceCanUseFind, let selectedServerID else { return }
        NotificationCenter.default.post(
            name: .hubWebFindPresent,
            object: nil,
            userInfo: HubWebFindAction.userInfo(serverID: selectedServerID, action: .present)
        )
    }

    func workspaceFindNext() {
        guard workspaceCanUseFind, let selectedServerID else { return }
        NotificationCenter.default.post(
            name: .hubWebFindNext,
            object: nil,
            userInfo: HubWebFindAction.userInfo(serverID: selectedServerID, action: .next)
        )
    }

    func workspaceFindPrevious() {
        guard workspaceCanUseFind, let selectedServerID else { return }
        NotificationCenter.default.post(
            name: .hubWebFindPrevious,
            object: nil,
            userInfo: HubWebFindAction.userInfo(serverID: selectedServerID, action: .previous)
        )
    }

    func consumePendingNavigationRequest(for serverID: UUID) -> HubNavigationRequest? {
        guard let request = pendingNavigationRequest, request.serverID == serverID else { return nil }
        pendingNavigationRequest = nil
        return request
    }

    func setPinned(_ entry: ServerEntry, pinned: Bool) {
        guard var found = document.entries.first(where: { $0.id == entry.id }) else { return }
        found.isPinned = pinned
        found.updatedAt = Date()
        do {
            try store.upsertEntry(found, in: &document)
            publishEntries()
            try store.save(document)
        } catch {
            lastConnectionMessage = "Could not update the pin state locally."
        }
    }

    func presentAddServer() {
        editorSheet = ServerEditorSheetModel(mode: .add)
    }

    func presentEditServer(_ entry: ServerEntry) {
        editorSheet = ServerEditorSheetModel(mode: .edit(entry))
    }

    func clearWebsiteSession(for serverID: UUID) {
        ServerWebsiteDataStorePool.shared.clearWebsiteData(for: serverID) { [weak self] in
            Task { @MainActor in
                NotificationCenter.default.post(
                    name: .serverWebViewReload,
                    object: nil,
                    userInfo: HubWebNavigationCommand.userInfo(serverID: serverID)
                )
                self?.lastConnectionMessage = nil
            }
        }
    }

    func applyWorkspaceResidencyMemoryPressure(_ level: HubWorkspaceWebViewResidency.MemoryPressureLevel) {
        workspaceResidencyPressure = level
        enforceWorkspaceResidencyBudget()
    }

    func deleteServer(_ entry: ServerEntry) {
        // Registry first: if the save fails the server still exists, so its cookies
        // and web storage must survive too. Restore the in-memory document on failure,
        // so a later unrelated save cannot persist a removal the user was told failed.
        let previous = document
        do {
            try store.removeEntry(id: entry.id, document: &document)
            pruneOrphanNavigationMetadata()
            try store.save(document)
        } catch {
            document = previous
            hubGlobalPreferences = document.hubGlobalPreferences
            lastConnectionMessage = "Could not remove the server from the local registry."
            return
        }
        ServerWebsiteDataStorePool.shared.releaseCachedStore(for: entry.id)
        retainedWorkspaceServerIDs.remove(entry.id)
        workspaceResidencyLRU.removeAll { $0 == entry.id }
        attentionCoordinator.deleteCapabilityToken(serverID: entry.id, origin: entry.originString)
        publishEntries()
        if selectedServerID == entry.id {
            selectedServerID = document.lastSelectedServerID ?? entries.first?.id
        }
        // Attention and cross-server search hold their own copy of the entries;
        // without this they keep a removed server until the next unrelated change.
        syncAttentionCoordinator()
        crossServerTaskSearch.configure(entries: entries)
        lastConnectionMessage = nil
    }

    func movePinned(from source: IndexSet, to destination: Int) {
        reorder(entries: pinnedEntries, subsetIDs: Set(pinnedEntries.map(\.id)), from: source, to: destination)
    }

    func moveGroup(named groupTitle: String, from source: IndexSet, to destination: Int) {
        let groupEntries: [ServerEntry]
        if groupTitle == "Servers" {
            groupEntries = entries.filter {
                !$0.isPinned && ( $0.groupName?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true )
            }
        } else {
            groupEntries = entries.filter {
                !$0.isPinned && $0.groupName?.trimmingCharacters(in: .whitespacesAndNewlines) == groupTitle
            }
        }
        reorder(entries: groupEntries, subsetIDs: Set(groupEntries.map(\.id)), from: source, to: destination)
    }

    func saveFromEditor(_ draft: ServerEditorDraft) async -> String? {
        isPerformingHealthCheck = true
        defer { isPerformingHealthCheck = false }

        do {
            let origin = try ServerOriginNormalizer.normalizeOriginInput(draft.originText)
            let originKey = ServerOriginNormalizer.canonicalOriginKey(for: origin)

            let outcome = await healthChecker.checkHealth(origin: origin)
            guard case .success(let projectName, _, _) = outcome else {
                if case .failure(let failure) = outcome {
                    return failure.userMessage
                }
                return "Could not verify the server."
            }

            // Everything this save touches before the write, so a failed write can undo it.
            let previous = document
            let previousSelection = selectedServerID
            let previousRetained = retainedWorkspaceServerIDs
            let previousResidencyLRU = workspaceResidencyLRU
            let previousVolatileHealth = volatileHealthByServerID
            let now = Date()
            let group = draft.groupName.trimmingCharacters(in: .whitespacesAndNewlines)
            let normalizedGroup = group.isEmpty ? nil : group
            let colorHex = draft.accentColorHex.trimmingCharacters(in: .whitespacesAndNewlines)
            let icon = draft.iconSymbolName.trimmingCharacters(in: .whitespacesAndNewlines)

            switch draft.mode {
            case .add:
                let reportedName = projectName?.trimmingCharacters(in: .whitespacesAndNewlines)
                let name = reportedName.flatMap { $0.isEmpty ? nil : $0 }
                    ?? ServerOriginNormalizer.defaultDisplayName(for: origin)
                let entry = ServerEntry(
                    name: name,
                    repositoryName: reportedName.flatMap { $0.isEmpty ? nil : $0 },
                    origin: origin,
                    createdAt: now,
                    updatedAt: now,
                    lastHealth: .healthy,
                    lastHealthAt: now,
                    sortOrder: document.entries.count,
                    accentColorHex: colorHex.isEmpty ? nil : colorHex,
                    iconSymbolName: icon.isEmpty ? nil : icon,
                    groupName: normalizedGroup,
                    isPinned: draft.isPinned
                )
                try store.upsertEntry(entry, in: &document)
                publishEntries()
                selectedServerID = entry.id
                document.lastSelectedServerID = entry.id
                noteWorkspaceUsed(entry.id)
            case .edit(let existing):
                let name = try ServerOriginNormalizer.validateDisplayName(draft.name)
                guard var entry = document.entries.first(where: { $0.id == existing.id }) else {
                    return "That server is no longer in the registry."
                }
                entry.name = name
                entry.originString = originKey
                entry.updatedAt = now
                entry.lastHealth = .healthy
                entry.lastHealthAt = now
                entry.accentColorHex = colorHex.isEmpty ? nil : colorHex
                entry.iconSymbolName = icon.isEmpty ? nil : icon
                entry.groupName = normalizedGroup
                entry.isPinned = draft.isPinned
                try store.upsertEntry(entry, in: &document)
                volatileHealthByServerID.removeValue(forKey: entry.id)
                publishEntries()
                selectedServerID = entry.id
                document.lastSelectedServerID = entry.id
                noteWorkspaceUsed(entry.id)
            }

            do {
                try store.save(document)
            } catch {
                // The edit was applied in memory before the write; undo it so the UI
                // matches what is on disk.
                document = previous
                selectedServerID = previousSelection
                retainedWorkspaceServerIDs = previousRetained
                workspaceResidencyLRU = previousResidencyLRU
                volatileHealthByServerID = previousVolatileHealth
                hubGlobalPreferences = document.hubGlobalPreferences
                publishEntries()
                throw error
            }
            syncAttentionCoordinator()
            crossServerTaskSearch.configure(entries: entries)
            lastConnectionMessage = nil
            return nil
        } catch ServerRegistryStoreError.duplicateOrigin {
            return "A server with this origin is already saved."
        } catch let error as ServerOriginError {
            return originErrorMessage(error)
        } catch {
            return "Could not save the server locally."
        }
    }

    func refreshHealth(
        for id: UUID,
        using checker: (any HealthChecking)? = nil,
        persistToDisk: Bool = true
    ) async {
        guard let index = document.entries.firstIndex(where: { $0.id == id }),
              let origin = document.entries[index].originURL
        else { return }

        let outcome = await (checker ?? healthChecker).checkHealth(origin: origin)
        var entry = document.entries[index]
        ReachabilityTransition.applyHealthCheck(to: &entry, outcome: outcome)
        if case .success(let projectName, let runtimeInfo, let projectPath) = outcome {
            updateRepositoryIdentity(for: &entry, projectName: projectName)
            if HubAccessPolicy.permitsLoopbackWithoutCapability(origin), let projectPath,
               projectPath.hasPrefix("/")
            {
                entry.localProjectPath = projectPath
            }
            if let runtimeInfo {
                runtimeInfoByServerID[id] = runtimeInfo
            } else {
                runtimeInfoByServerID.removeValue(forKey: id)
            }
        }
        if persistToDisk {
            document.entries[index] = entry
            volatileHealthByServerID.removeValue(forKey: id)
        } else {
            // Startup reachability is deliberately volatile, but identity learned
            // from a successful loopback response must survive an offline relaunch.
            // Copy only identity fields so the sweep never persists health or times.
            let persistedEntry = document.entries[index]
            let identityChanged = persistedEntry.name != entry.name
                || persistedEntry.repositoryName != entry.repositoryName
                || persistedEntry.localProjectPath != entry.localProjectPath
            if identityChanged {
                document.entries[index].name = entry.name
                document.entries[index].repositoryName = entry.repositoryName
                document.entries[index].localProjectPath = entry.localProjectPath
                try? store.save(document)
            }
            volatileHealthByServerID[id] = VolatileServerHealth(
                health: entry.lastHealth,
                checkedAt: entry.lastHealthAt,
                name: entry.name,
                repositoryName: entry.repositoryName,
                localProjectPath: entry.localProjectPath
            )
        }
        publishEntries()
        attentionCoordinator.updateHealth(entries: entries)

        if selectedServerID == id, case .failure(let failure) = outcome {
            lastConnectionMessage = failure.userMessage
        } else if selectedServerID == id {
            lastConnectionMessage = nil
        }

        if persistToDisk {
            try? store.save(document)
        }
        crossServerTaskSearch.configure(entries: entries)
    }

    func performLocalServiceAction(_ action: LocalRepoOSServiceAction, for entry: ServerEntry) async {
        guard entry.originURL.map(HubAccessPolicy.permitsLoopbackWithoutCapability) == true,
              let root = entry.localProjectPath
        else {
            serviceActionMessage = "RepoOS needs to see this local server online once before it can manage its background service."
            return
        }
        do {
            try await LocalRepoOSServiceController.perform(action, projectRoot: root)
            serviceActionMessage = action.successMessage
            if action != .stop {
                try? await Task.sleep(nanoseconds: 750_000_000)
                await refreshHealth(for: entry.id)
            }
        } catch {
            serviceActionMessage = error.localizedDescription
        }
    }

    /// Starts a previously verified local RepoOS service and waits for its health
    /// endpoint before the workspace reloads. Remote servers are intentionally
    /// excluded: the Hub must never attempt to execute commands on another host.
    func startLocalServerAndWait(for entry: ServerEntry) async -> Bool {
        guard entry.originURL.map(HubAccessPolicy.permitsLoopbackWithoutCapability) == true,
              let root = entry.localProjectPath
        else {
            serviceActionMessage = "RepoOS needs to see this local server online once before it can manage its background service."
            return false
        }

        do {
            try await LocalRepoOSServiceController.perform(.start, projectRoot: root)
            let startupChecker = RepoOSHealthChecker(timeout: 1)
            let deadline = Date().addingTimeInterval(30)
            repeat {
                try await Task.sleep(nanoseconds: 500_000_000)
                await refreshHealth(for: entry.id, using: startupChecker)
                if document.entries.first(where: { $0.id == entry.id })?.lastHealth == .healthy {
                    return true
                }
            } while Date() < deadline
            serviceActionMessage = "RepoOS did not become ready within 30 seconds. Check the service logs, then try again."
        } catch {
            serviceActionMessage = error.localizedDescription
        }
        return false
    }

    func refreshAllHealth() async {
        for entry in entries {
            await refreshHealth(for: entry.id, persistToDisk: false)
        }
    }

    private func updateRepositoryIdentity(for entry: inout ServerEntry, projectName: String?) {
        let reportedName = projectName?.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let reportedName, !reportedName.isEmpty else { return }

        let fallbackName = entry.originURL.map(ServerOriginNormalizer.defaultDisplayName) ?? "RepoOS server"
        if entry.name == fallbackName {
            entry.name = reportedName
        }
        entry.repositoryName = reportedName
    }

    func updateWorkspaceAccentColor(_ color: String?, for serverID: UUID) {
        guard let index = document.entries.firstIndex(where: { $0.id == serverID }) else { return }
        let normalized = ServerAccentColor.normalizedHex(color)
        guard document.entries[index].accentColorHex != normalized else { return }
        document.entries[index].accentColorHex = normalized
        document.entries[index].updatedAt = Date()
        publishEntries()
        try? store.save(document)
    }

    private func noteWorkspaceUsed(_ serverID: UUID) {
        workspaceResidencyLRU = HubWorkspaceWebViewResidency.touch(serverID: serverID, in: workspaceResidencyLRU)
        retainedWorkspaceServerIDs.insert(serverID)
        enforceWorkspaceResidencyBudget()
    }

    private func enforceWorkspaceResidencyBudget() {
        let maxInactive = HubWorkspaceWebViewResidency.maxInactive(for: workspaceResidencyPressure)
        let (newRetained, evicted) = HubWorkspaceWebViewResidency.applyingBudget(
            retained: retainedWorkspaceServerIDs,
            lruOrder: workspaceResidencyLRU,
            activeServerID: selectedServerID,
            maxInactive: maxInactive
        )
        guard !evicted.isEmpty else { return }
        for serverID in evicted {
            ServerWebsiteDataStorePool.shared.releaseCachedStore(for: serverID)
        }
        retainedWorkspaceServerIDs = newRetained
        workspaceResidencyLRU.removeAll { evicted.contains($0) }
    }

    private func persistQuietly() {
        try? store.save(document)
    }

    private func publishEntries() {
        entries = document.entries.map { entry in
            volatileHealthByServerID[entry.id]?.applying(to: entry) ?? entry
        }.sorted(by: entrySort)
    }

    private func syncAttentionCoordinator() {
        attentionCoordinator.configure(
            entries: entries,
            selectedServerID: selectedServerID,
            global: hubGlobalPreferences
        )
    }

    private func upsertRecentMetadata(_ metadata: ServerRecentMetadata) {
        if let index = document.serverRecents.firstIndex(where: { $0.serverID == metadata.serverID }) {
            document.serverRecents[index] = metadata
        } else {
            document.serverRecents.append(metadata)
        }
    }

    private func pruneOrphanNavigationMetadata() {
        let valid = Set(document.entries.map(\.id))
        document.serverRecents = HubRecentsRetention.prune(metadata: document.serverRecents, validServerIDs: valid)
        document.pinnedTaskContexts = HubRecentsRetention.prune(pinned: document.pinnedTaskContexts, validServerIDs: valid)
        document.hubGlobalPreferences.serverTabOrder.removeAll { !valid.contains($0) }
        document.hubGlobalPreferences.hiddenServerTabIDs.removeAll { !valid.contains($0) }
        hubGlobalPreferences = document.hubGlobalPreferences
    }

    private func restorePendingRouteForSelectedServer() {
        guard let serverID = selectedServerID,
              let meta = document.serverRecents.first(where: { $0.serverID == serverID }),
              let path = meta.lastRoutePath
        else { return }
        pendingNavigationRequest = HubNavigationRequest(serverID: serverID, path: path)
    }

    private func reorder(entries subset: [ServerEntry], subsetIDs: Set<UUID>, from source: IndexSet, to destination: Int) {
        var ordered = document.entries.sorted(by: entrySort)
        var visible = subset
        visible.move(fromOffsets: source, toOffset: destination)
        var iterator = visible.makeIterator()
        for index in ordered.indices where subsetIDs.contains(ordered[index].id) {
            if let next = iterator.next() {
                ordered[index] = next
            }
        }
        for index in ordered.indices {
            ordered[index].sortOrder = index
            if volatileHealthByServerID[ordered[index].id] != nil,
               let persisted = document.entries.first(where: { $0.id == ordered[index].id }) {
                ordered[index].lastHealth = persisted.lastHealth
                ordered[index].lastHealthAt = persisted.lastHealthAt
                ordered[index].name = persisted.name
                ordered[index].repositoryName = persisted.repositoryName
                ordered[index].localProjectPath = persisted.localProjectPath
            }
        }
        document.entries = ordered
        self.entries = ordered.map { entry in
            volatileHealthByServerID[entry.id]?.applying(to: entry) ?? entry
        }
        try? store.save(document)
    }

    private var entrySort: (ServerEntry, ServerEntry) -> Bool {
        { lhs, rhs in
            if lhs.sortOrder != rhs.sortOrder { return lhs.sortOrder < rhs.sortOrder }
            return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
        }
    }

    private func originErrorMessage(_ error: ServerOriginError) -> String {
        switch error {
        case .empty: return "Enter a server address."
        case .invalidURL: return "That does not look like a valid URL."
        case .notHTTPS: return "That address is not supported. Use a server URL or hostname."
        case .credentialsNotAllowed: return "Remove credentials from the URL and sign in through the web UI instead."
        case .fragmentNotAllowed, .queryNotAllowed, .pathNotAllowed:
            return "Use the server root origin only, without paths or query parameters."
        case .missingHost: return "The URL must include a host name."
        case .nameEmpty: return "Enter a display name for this server."
        case .nameTooLong: return "Display names can be at most 80 characters."
        }
    }
}

struct ServerEditorDraft {
    enum Mode {
        case add
        case edit(ServerEntry)
    }

    var mode: Mode
    var name: String
    var originText: String
    var groupName: String
    var accentColorHex: String
    var iconSymbolName: String
    var isPinned: Bool
}

struct ServerEditorSheetModel: Identifiable {
    enum Mode {
        case add
        case edit(ServerEntry)
    }

    let id = UUID()
    let mode: Mode

    init(mode: Mode) {
        self.mode = mode
    }
}

extension ServerEditorDraft {
    init(mode: ServerEditorSheetModel.Mode) {
        switch mode {
        case .add:
            self.mode = .add
            name = ""
            originText = ""
            groupName = ""
            accentColorHex = ""
            iconSymbolName = "server.rack"
            isPinned = false
        case .edit(let entry):
            self.mode = .edit(entry)
            name = entry.name
            originText = entry.originString
            groupName = entry.groupName ?? ""
            accentColorHex = entry.accentColorHex ?? ""
            iconSymbolName = entry.iconSymbolName ?? "server.rack"
            isPinned = entry.isPinned
        }
    }
}
