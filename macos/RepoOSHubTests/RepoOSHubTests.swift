import AppKit
import Sparkle
import XCTest
@testable import RepoOSHub

final class RepoOSHubTests: XCTestCase {
    func testReleaseBuildVersionsOrderWithSparkle() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let script = root.appendingPathComponent("scripts/hub-build-version.sh")
        func version(_ tag: String) throws -> String {
            let process = Process()
            let output = Pipe()
            process.executableURL = URL(fileURLWithPath: "/bin/bash")
            process.arguments = [script.path, tag]
            process.standardOutput = output
            try process.run()
            process.waitUntilExit()
            XCTAssertEqual(process.terminationStatus, 0, tag)
            return String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let comparator = SUStandardVersionComparator.default
        let cases = [
            ("v1.2.3-alpha.1", "v1.2.3"),
            ("v1.2.3-beta.2", "v1.2.3"),
            ("v1.2.3-canary.3", "v1.2.3"),
            ("v1.2.3-rc.1", "v1.2.3"),
            ("v1.2.3", "v1.2.4-rc.1"),
            ("v1.9.9", "v1.10.0-beta.1"),
            ("v1.99.99", "v2.0.0-rc.1"),
            ("v0.0.0-rc.1", "v0.0.0"),
        ]
        for (older, newer) in cases {
            let olderVersion = try version(older)
            let newerVersion = try version(newer)
            XCTAssertEqual(comparator.compareVersion(olderVersion, toVersion: newerVersion), .orderedAscending,
                           "\(older) (\(olderVersion)) must sort before \(newer) (\(newerVersion))")
        }
    }

    func testScaffoldHasStableAppIdentity() throws {
        XCTAssertEqual(Bundle(for: Self.self).bundleIdentifier, "org.repoos.hub.tests")
    }

    /// #0859 E4: a new Hub window fills most of the visible screen instead of
    /// opening at its 880x520 minimum, and still never shrinks below it.
    func testDefaultWindowSizeFillsMostOfTheVisibleFrame() {
        let visible = CGRect(x: 0, y: 0, width: 1600, height: 1000)
        let size = HubWindowDefaults.defaultWindowSize(for: visible)
        XCTAssertEqual(size.width, 1440, accuracy: 0.5)
        XCTAssertEqual(size.height, 900, accuracy: 0.5)
    }

    func testDefaultWindowSizeClampsToTheMinimumOnASmallScreen() {
        let small = HubWindowDefaults.defaultWindowSize(
            for: CGRect(x: 0, y: 0, width: 800, height: 400)
        )
        XCTAssertEqual(small.width, HubWindowDefaults.minWidth)
        XCTAssertEqual(small.height, HubWindowDefaults.minHeight)

        let tiny = HubWindowDefaults.defaultWindowSize(
            for: CGRect(x: 0, y: 0, width: 640, height: 480)
        )
        XCTAssertEqual(tiny.width, HubWindowDefaults.minWidth)
        XCTAssertEqual(tiny.height, HubWindowDefaults.minHeight)
    }

    func testDefaultWindowSizeFallsBackToTheMinimumWithoutAScreen() {
        let size = HubWindowDefaults.defaultWindowSize(for: nil)
        XCTAssertEqual(size.width, HubWindowDefaults.minWidth)
        XCTAssertEqual(size.height, HubWindowDefaults.minHeight)
    }

    func testDockIconTracksLightAndDarkAppearance() throws {
        XCTAssertEqual(
            DockIconAppearanceController.assetName(for: NSAppearance(named: .aqua)!),
            NSImage.Name("DockIconLight")
        )
        XCTAssertEqual(
            DockIconAppearanceController.assetName(for: NSAppearance(named: .darkAqua)!),
            NSImage.Name("DockIconDark")
        )
    }

    func testGeneratedHubIconsHaveTransparentOuterCorners() throws {
        let assets = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("RepoOSHub/Assets.xcassets", isDirectory: true)

        let pngs = [
            assets.appendingPathComponent("DockIconDark.imageset/DockIcon-dark@1x.png"),
            assets.appendingPathComponent("DockIconDark.imageset/DockIcon-dark@2x.png"),
            assets.appendingPathComponent("DockIconLight.imageset/DockIcon-light@1x.png"),
            assets.appendingPathComponent("DockIconLight.imageset/DockIcon-light@2x.png"),
            assets.appendingPathComponent("AppIcon.appiconset/AppIcon-512.png"),
            assets.appendingPathComponent("AppIcon.appiconset/AppIcon-1024.png"),
        ]

        for url in pngs {
            let data = try Data(contentsOf: url)
            guard let rep = NSBitmapImageRep(data: data) else {
                XCTFail("could not decode \(url.lastPathComponent)")
                continue
            }
            let width = rep.pixelsWide
            let height = rep.pixelsHigh
            let corners = [
                ("top-left", 0, 0),
                ("top-right", width - 1, 0),
                ("bottom-left", 0, height - 1),
                ("bottom-right", width - 1, height - 1),
            ]
            for (label, x, y) in corners {
                let alpha = Self.alpha(topLeftX: x, topLeftY: y, in: rep)
                XCTAssertLessThanOrEqual(
                    alpha,
                    0.01,
                    "\(url.lastPathComponent) \(label) should be transparent, got alpha \(alpha)"
                )
            }
            let centerAlpha = Self.alpha(topLeftX: width / 2, topLeftY: height / 2, in: rep)
            XCTAssertGreaterThan(
                centerAlpha,
                0.5,
                "\(url.lastPathComponent) center should be opaque, got alpha \(centerAlpha)"
            )
        }
    }

    private static func alpha(topLeftX: Int, topLeftY: Int, in rep: NSBitmapImageRep) -> CGFloat {
        let y = rep.pixelsHigh - 1 - topLeftY
        guard let color = rep.colorAt(x: topLeftX, y: y)?.usingColorSpace(.sRGB) else { return -1 }
        return color.alphaComponent
    }
}
