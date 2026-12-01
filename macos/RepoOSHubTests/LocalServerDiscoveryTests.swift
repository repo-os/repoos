import os
import XCTest
@testable import RepoOSHub

final class LocalServerDiscoveryTests: XCTestCase {
    /// These tests exercise the fallback scan and must not depend on the developer's live registry.
    private var emptyRegistrySource: RunningServerRegistrySource {
        RunningServerRegistrySource(
            directoryURL: FileManager.default.temporaryDirectory
                .appendingPathComponent("RepoOSHubTests-absent-\(UUID().uuidString)", isDirectory: true)
        )
    }

    func testListeningPortEnumeratorUsesLsofWhenAvailable() {
        let ports = LocalListeningPortEnumerator.listeningPorts(in: 7000 ... 7999)
        XCTAssertNotNil(ports, "lsof should be available on macOS CI and dev machines")
    }

    func testLiveDiscoveryFindsLocalRepoOSWhenServingOn7559() async throws {
        let origin = URL(string: "http://localhost:7559")!
        let probe = RepoOSHealthChecker(timeout: 1.25)
        guard case .success(let projectName, _, _) = await probe.checkHealth(origin: origin) else {
            throw XCTSkip("No RepoOS server on localhost:7559")
        }

        let found = await LocalServerDiscovery.discover(knownLocalPorts: [])
        let match = found.first { $0.port == 7559 }
        XCTAssertNotNil(match)
        XCTAssertEqual(match?.originString, "localhost:7559")
        if let projectName {
            XCTAssertEqual(match?.projectName, projectName)
        }
    }

    func testParseLsofFieldOutputExtractsPortsInRange() {
        let sample = """
        p1234
        n127.0.0.1:7171
        p5678
        n*:7559
        n[::1]:7845
        n127.0.0.1:6999
        n127.0.0.1:8000
        """
        let ports = LocalListeningPortEnumerator.parsePorts(
            from: Data(sample.utf8),
            in: 7000 ... 7999
        )
        XCTAssertEqual(ports, [7171, 7559, 7845])
    }

    func testDiscoverFindsServersUnderSimulatedLatency() async {
        let ports = Array(7000 ... 7099)
        let checker = LatencyTrackingHealthChecker(
            latency: .milliseconds(80),
            responders: [
                7010: .success(projectName: "Alpha", runtimeInfo: nil, projectPath: nil),
                7055: .success(projectName: "Beta", runtimeInfo: nil, projectPath: nil),
            ]
        )

        let found = await LocalServerDiscovery.discover(
            knownLocalPorts: [],
            configuration: LocalServerDiscoveryConfiguration(
                maxConcurrency: 32,
                probeTimeout: 1.25,
                overallDeadline: 5.0
            ),
            healthChecker: checker,
            registrySource: emptyRegistrySource,
            listeningPortEnumerator: { _ in nil },
            portsToProbe: ports
        )

        XCTAssertEqual(found.map(\.port), [7010, 7055])
        XCTAssertEqual(found.map(\.displayName), ["Alpha", "Beta"])
        XCTAssertLessThanOrEqual(checker.peakConcurrency(), 32)
        XCTAssertGreaterThan(checker.peakConcurrency(), 1)
    }

    func testDiscoverRespectsBoundedConcurrency() async {
        let ports = Array(7000 ... 7199)
        let checker = LatencyTrackingHealthChecker(
            latency: .milliseconds(50),
            responders: [7100: .success(projectName: "One", runtimeInfo: nil, projectPath: nil)]
        )

        _ = await LocalServerDiscovery.discover(
            knownLocalPorts: [],
            configuration: LocalServerDiscoveryConfiguration(
                maxConcurrency: 16,
                probeTimeout: 1.0,
                overallDeadline: 10.0
            ),
            healthChecker: checker,
            registrySource: emptyRegistrySource,
            listeningPortEnumerator: { _ in nil },
            portsToProbe: ports
        )

        XCTAssertLessThanOrEqual(checker.peakConcurrency(), 16)
    }

    func testDiscoverExcludesKnownPorts() async {
        let checker = LatencyTrackingHealthChecker(
            latency: .zero,
            responders: [
                7171: .success(projectName: "Main", runtimeInfo: nil, projectPath: nil),
                7559: .success(projectName: "Other", runtimeInfo: nil, projectPath: nil),
            ]
        )

        let found = await LocalServerDiscovery.discover(
            knownLocalPorts: [7171],
            configuration: LocalServerDiscoveryConfiguration(overallDeadline: 2.0),
            healthChecker: checker,
            registrySource: emptyRegistrySource,
            listeningPortEnumerator: { _ in [7171, 7559] }
        )

        XCTAssertEqual(found.map(\.port), [7559])
    }

    func testDiscoverRetriesOnceOnTimeout() async {
        let checker = FlakyTimeoutHealthChecker(
            succeedOnPort: 7559,
            failAttemptsBeforeSuccess: 1
        )

        let found = await LocalServerDiscovery.discover(
            knownLocalPorts: [],
            configuration: LocalServerDiscoveryConfiguration(overallDeadline: 2.0),
            healthChecker: checker,
            registrySource: emptyRegistrySource,
            listeningPortEnumerator: { _ in [7559] }
        )

        XCTAssertEqual(found.map(\.port), [7559])
        XCTAssertEqual(checker.attempts(for: 7559), 2)
    }

    func testDiscoverIgnoresConnectionRefusedWithoutRetry() async {
        let checker = LatencyTrackingHealthChecker(
            latency: .zero,
            responders: [:]
        )

        let found = await LocalServerDiscovery.discover(
            knownLocalPorts: [],
            configuration: LocalServerDiscoveryConfiguration(overallDeadline: 1.0),
            healthChecker: checker,
            registrySource: emptyRegistrySource,
            listeningPortEnumerator: { _ in [7200] }
        )

        XCTAssertTrue(found.isEmpty)
        XCTAssertEqual(checker.attempts(for: 7200), 1)
    }

    func testDiscoverStreamsPartialResults() async {
        let checker = LatencyTrackingHealthChecker(
            latency: .milliseconds(30),
            responders: [
                7010: .success(projectName: "First", runtimeInfo: nil, projectPath: nil),
                7020: .success(projectName: "Second", runtimeInfo: nil, projectPath: nil),
            ]
        )

        let recorder = PartialSnapshotRecorder()
        _ = await LocalServerDiscovery.discover(
            knownLocalPorts: [],
            configuration: LocalServerDiscoveryConfiguration(
                maxConcurrency: 1,
                overallDeadline: 5.0
            ),
            healthChecker: checker,
            registrySource: emptyRegistrySource,
            listeningPortEnumerator: { _ in nil },
            portsToProbe: [7010, 7020],
            onUpdate: { partial in
                recorder.append(partial.map(\.port))
            }
        )

        let snapshots = recorder.snapshotList
        XCTAssertFalse(snapshots.isEmpty)
        XCTAssertTrue(snapshots.contains { $0 == [7010] })
        XCTAssertEqual(snapshots.last, [7010, 7020])
    }

    func testDiscoverCancelsInFlightWorkAtOverallDeadline() async {
        let checker = LatencyTrackingHealthChecker(
            latency: .seconds(3),
            responders: [
                7010: .success(projectName: "Late", runtimeInfo: nil, projectPath: nil),
            ]
        )

        let start = ContinuousClock.now
        let found = await LocalServerDiscovery.discover(
            knownLocalPorts: [],
            configuration: LocalServerDiscoveryConfiguration(
                maxConcurrency: 1,
                probeTimeout: 5.0,
                overallDeadline: 0.35
            ),
            healthChecker: checker,
            registrySource: emptyRegistrySource,
            listeningPortEnumerator: { _ in nil },
            portsToProbe: Array(7000 ... 7020)
        )

        let elapsed = start.duration(to: .now)
        XCTAssertTrue(found.isEmpty)
        XCTAssertLessThan(elapsed, .seconds(1.5))
    }

    func testDiscoverUsesListeningPortsWhenEnumeratorSucceeds() async {
        let checker = LatencyTrackingHealthChecker(
            latency: .zero,
            responders: [
                7400: .success(projectName: "From lsof", runtimeInfo: nil, projectPath: nil),
            ]
        )

        let found = await LocalServerDiscovery.discover(
            knownLocalPorts: [],
            configuration: LocalServerDiscoveryConfiguration(overallDeadline: 2.0),
            healthChecker: checker,
            registrySource: emptyRegistrySource,
            listeningPortEnumerator: { _ in [7400] }
        )

        XCTAssertEqual(found.map(\.port), [7400])
        XCTAssertEqual(checker.probedPorts(), [7400])
    }
}

// MARK: - Test doubles

private final class PartialSnapshotRecorder: @unchecked Sendable {
    private let snapshots = OSAllocatedUnfairLock(initialState: [[Int]]())

    func append(_ ports: [Int]) {
        snapshots.withLock { $0.append(ports) }
    }

    var snapshotList: [[Int]] {
        snapshots.withLock { $0 }
    }
}

private struct LatencyTrackingState {
    var inFlight = 0
    var peak = 0
    var attemptCounts: [Int: Int] = [:]
    var probedPortOrder: [Int] = []
}

private final class LatencyTrackingHealthChecker: HealthChecking, @unchecked Sendable {
    private let state = OSAllocatedUnfairLock(initialState: LatencyTrackingState())

    let latency: Duration
    let responders: [Int: HealthCheckOutcome]

    init(latency: Duration, responders: [Int: HealthCheckOutcome]) {
        self.latency = latency
        self.responders = responders
    }

    func checkHealth(origin: URL) async -> HealthCheckOutcome {
        let port = origin.port ?? -1
        state.withLock { tracked in
            tracked.inFlight += 1
            tracked.peak = max(tracked.peak, tracked.inFlight)
            tracked.attemptCounts[port, default: 0] += 1
            tracked.probedPortOrder.append(port)
        }

        if latency != .zero {
            try? await Task.sleep(for: latency)
            if Task.isCancelled { return .failure(.network("cancelled")) }
        }

        state.withLock { tracked in
            tracked.inFlight -= 1
        }

        if let outcome = responders[port] {
            return outcome
        }
        return .failure(.network("connection refused"))
    }

    func peakConcurrency() -> Int {
        state.withLock { $0.peak }
    }

    func attempts(for port: Int) -> Int {
        state.withLock { $0.attemptCounts[port, default: 0] }
    }

    func probedPorts() -> [Int] {
        state.withLock { $0.probedPortOrder }
    }
}

private final class FlakyTimeoutHealthChecker: HealthChecking, @unchecked Sendable {
    private let attemptCounts = OSAllocatedUnfairLock(initialState: [Int: Int]())

    let succeedOnPort: Int
    let failAttemptsBeforeSuccess: Int

    init(succeedOnPort: Int, failAttemptsBeforeSuccess: Int) {
        self.succeedOnPort = succeedOnPort
        self.failAttemptsBeforeSuccess = failAttemptsBeforeSuccess
    }

    func checkHealth(origin: URL) async -> HealthCheckOutcome {
        let port = origin.port ?? -1
        let attempt = attemptCounts.withLock { counts -> Int in
            let next = counts[port, default: 0]
            counts[port] = next + 1
            return next
        }

        guard port == succeedOnPort else {
            return .failure(.network("refused"))
        }
        if attempt < failAttemptsBeforeSuccess {
            return .failure(.timeout)
        }
        return .success(projectName: "Retry win", runtimeInfo: nil, projectPath: nil)
    }

    func attempts(for port: Int) -> Int {
        attemptCounts.withLock { $0[port, default: 0] }
    }
}

final class TailnetResultsTests: XCTestCase {
    func testMergeStoppedAndFailedPeers() throws {
        let data = Data(#"{"servers":[{"host":"bee","projectName":"One","url":"https://bee.ts.net:443/","valid":false},{"host":"bee","projectName":"One","url":"https://bee.ts.net","valid":false},{"host":"mini","unreachable":true,"reason":"timed out"}]}"#.utf8)
        let saved = ServerEntry(name: "One", origin: URL(string: "https://bee.ts.net")!)
        let result = try TailnetResults.parse(data, saved: [saved])
        XCTAssertEqual(result.projects.count, 1)
        XCTAssertTrue(result.projects[0].saved)
        XCTAssertFalse(result.projects[0].running)
        XCTAssertEqual(result.failures, ["mini: timed out"])
    }

    func testProjectWithoutHTTPSRemainsVisible() throws {
        let data = Data(#"{"servers":[{"host":"bee","port":7171,"projectName":"Stopped","valid":false}]}"#.utf8)
        let result = try TailnetResults.parse(data, saved: [])
        XCTAssertEqual(result.projects.first?.name, "Stopped")
        XCTAssertEqual(result.projects.first?.running, false)
        XCTAssertEqual(result.projects.first?.supported, false)
    }

    func testUnsupportedHTTPSPathIsShownWithoutChangingItsAddress() throws {
        let data = Data(#"{"servers":[{"host":"bee","projectName":"Project","url":"https://bee.ts.net/project"}]}"#.utf8)
        let project = try XCTUnwrap(TailnetResults.parse(data, saved: []).projects.first)
        XCTAssertEqual(project.url, "https://bee.ts.net/project")
        XCTAssertFalse(project.supported)
    }

    func testEmptyDisabledUnavailableAndMalformedResponses() throws {
        for (json, expected) in [
            (#"{"servers":[]}"#, "No RepoOS projects were found on this tailnet."),
            (#"{"disabled":true}"#, "Tailnet discovery is turned off on this server."),
            (#"{"tailscaleUnavailable":true}"#, "Tailscale discovery is unavailable on this server.")
        ] {
            XCTAssertEqual(try TailnetResults.parse(Data(json.utf8), saved: []).message, expected)
        }
        XCTAssertThrowsError(try TailnetResults.parse(Data("bad".utf8), saved: []))
    }
}
