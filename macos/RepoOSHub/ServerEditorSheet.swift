import SwiftUI

struct ServerEditorSheet: View {
    @EnvironmentObject private var appState: HubAppState
    @Environment(\.dismiss) private var dismiss

    let model: ServerEditorSheetModel
    @State private var draft: ServerEditorDraft
    @State private var errorMessage: String?
    @FocusState private var focusedField: Field?
    @State private var discoveredServers: [DiscoveredLocalServer] = []
    @State private var isDiscovering = false
    @State private var tailnet: TailnetResults?
    @State private var isFindingTailnet = false

    private enum Field: Hashable {
        case name, origin, group, icon, color
    }

    init(model: ServerEditorSheetModel) {
        self.model = model
        _draft = State(initialValue: ServerEditorDraft(mode: model.mode))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(title)
                .font(.title2.weight(.semibold))

            Text(addsServer
                ? "Paste a RepoOS server address. We’ll infer the connection and check it before saving."
                : "Update this server’s name and sidebar appearance.")
                .font(.callout)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            Form {
                if addsServer {
                    TextField("Server URL", text: $draft.originText, prompt: Text("localhost:port or repo.example.com"))
                        .focused($focusedField, equals: .origin)
                } else {
                    TextField("Display name", text: $draft.name)
                        .focused($focusedField, equals: .name)
                    TextField("Server origin", text: $draft.originText)
                        .focused($focusedField, equals: .origin)
                    TextField("Group (optional)", text: $draft.groupName)
                        .focused($focusedField, equals: .group)
                    TextField("SF Symbol name (optional)", text: $draft.iconSymbolName)
                        .focused($focusedField, equals: .icon)
                    TextField("Accent color hex (optional)", text: $draft.accentColorHex)
                        .focused($focusedField, equals: .color)
                    Toggle("Pin in sidebar", isOn: $draft.isPinned)
                }
            }
            .formStyle(.grouped)

            if addsServer {
                LocalDiscoverySection(
                    servers: discoveredServers,
                    isDiscovering: isDiscovering,
                    onSelect: { draft.originText = $0.originString },
                    onScanAgain: { Task { await runDiscovery(includePortScan: true) } }
                )
            }

            if addsServer {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Tailnet projects").font(.subheadline.weight(.semibold))
                        Spacer()
                        if isFindingTailnet { ProgressView().controlSize(.mini) }
                        Button("Find servers on my tailnet") { Task { await findTailnet() } }
                            .disabled(isFindingTailnet || appState.entries.isEmpty)
                    }
                    if appState.entries.isEmpty {
                        Text("Save a server first to find projects on your tailnet.").font(.caption).foregroundStyle(.secondary)
                    }
                    if let tailnet {
                        if let message = tailnet.message { Text(message).font(.caption).foregroundStyle(.secondary) }
                        ScrollView {
                            VStack(alignment: .leading, spacing: 6) {
                                ForEach(tailnet.projects) { project in
                                    HStack {
                                        VStack(alignment: .leading) {
                                            Text(project.name).font(.callout)
                                            Text(project.url.isEmpty ? project.host : "\(project.host) · \(project.url)").font(.caption).foregroundStyle(.secondary)
                                            Text("\(project.running ? "Running" : "Not running")\(project.saved ? " · Saved" : "")")
                                                .font(.caption).foregroundStyle(.secondary)
                                        }
                                        Spacer()
                                        if !project.supported {
                                            Text(project.url.isEmpty ? "HTTPS address unavailable" : "URL paths are not supported").font(.caption).foregroundStyle(.secondary)
                                        } else if !project.saved {
                                            Button("Use") { draft.originText = project.url }
                                                .help("Use this address, then add the server")
                                        }
                                    }
                                }
                                if !tailnet.failures.isEmpty {
                                    Text("Peers that could not be checked").font(.caption.weight(.semibold))
                                    ForEach(tailnet.failures, id: \.self) { Text($0).font(.caption).foregroundStyle(.secondary) }
                                }
                            }
                        }.frame(maxHeight: 150)
                    }
                }
            }

            if let errorMessage {
                Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.red)
                    .font(.callout)
                    .accessibilityLabel("Error: \(errorMessage)")
            }

            HStack {
                Button("Cancel") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Spacer()
                Button(primaryActionTitle) {
                    Task { await save() }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(appState.isPerformingHealthCheck)
            }
        }
        .padding(24)
        .frame(width: 460)
        .onAppear {
            focusedField = addsServer ? .origin : .name
            if addsServer { Task { await runDiscovery() } }
        }
    }

    private var title: String {
        switch model.mode {
        case .add: return "Add server"
        case .edit: return "Edit server"
        }
    }

    private var primaryActionTitle: String {
        appState.isPerformingHealthCheck ? "Checking…" : (addsServer ? "Add server" : "Save")
    }

    private var addsServer: Bool {
        if case .add = model.mode { return true }
        return false
    }

    private func save() async {
        errorMessage = await appState.saveFromEditor(draft)
        if errorMessage == nil {
            dismiss()
        }
    }

    private func findTailnet() async {
        guard let server = appState.entries.first else { return }
        isFindingTailnet = true
        tailnet = await TailnetDiscovery.discover(server: server, saved: appState.entries)
        isFindingTailnet = false
    }

    private func runDiscovery(includePortScan: Bool = false) async {
        isDiscovering = true
        let knownPorts = Set(appState.entries.compactMap { entry -> Int? in
            guard let url = entry.originURL,
                  url.host == "localhost" || url.host == "127.0.0.1"
            else { return nil }
            return url.port
        })
        discoveredServers = await LocalServerDiscovery.discover(
            knownLocalPorts: knownPorts,
            includePortScan: includePortScan,
            onUpdate: { partial in
                Task { @MainActor in
                    discoveredServers = partial
                }
            }
        )
        isDiscovering = false
    }
}

private struct LocalDiscoverySection: View {
    let servers: [DiscoveredLocalServer]
    let isDiscovering: Bool
    let onSelect: (DiscoveredLocalServer) -> Void
    let onScanAgain: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Text("Running locally")
                        .font(.subheadline.weight(.semibold))
                    if isDiscovering {
                        ProgressView()
                            .controlSize(.mini)
                            .scaleEffect(0.7)
                    }
                    Spacer(minLength: 8)
                    Button("Scan again") {
                        onScanAgain()
                    }
                    .buttonStyle(.link)
                    .font(.caption)
                    .disabled(isDiscovering)
                    .help("Search the local port range for RepoOS servers not listed from the registry")
                }

                if !servers.isEmpty {
                    VStack(spacing: 2) {
                        ForEach(servers) { server in
                            HStack {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(server.displayName)
                                        .font(.callout)
                                    Text(server.originString)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button {
                                    onSelect(server)
                                } label: {
                                    Image(systemName: "plus.circle.fill")
                                        .font(.title3)
                                        .foregroundStyle(.blue)
                                }
                                .buttonStyle(.plain)
                                .help("Use \(server.originString)")
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 7))
                        }
                    }
                }
        }
    }
}
