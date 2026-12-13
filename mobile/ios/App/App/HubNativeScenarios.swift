import XCTest
@testable import App

final class HubNativeScenarios: XCTestCase {
    @MainActor
    func testNativeShellLaunchesThroughCapacitorAppDelegate() {
        let delegate = AppDelegate()
        XCTAssertTrue(
            delegate.application(UIApplication.shared, didFinishLaunchingWithOptions: nil),
            "The native shell must allow the Capacitor app lifecycle to launch."
        )
    }

    func testHostileOriginCannotInvokePrivilegedNativeApis() throws {
        throw XCTSkip(
            "Run the executable hostile-origin integration scenario in mobile/tests/native/picker.spec.ts on a simulator/emulator. The app has no custom Swift bridge; this check must exercise the packaged InAppBrowser container."
        )
    }

    func testBiometricLockRejectsFailureAndAcceptsSuccess() throws {
        throw XCTSkip(
            "Run the Appium biometric scenario on an enrolled iOS simulator; a unit test cannot supply LocalAuthentication results to the packaged plugin."
        )
    }
}
