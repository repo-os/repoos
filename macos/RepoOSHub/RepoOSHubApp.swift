import AppKit
import ObjectiveC
import Sparkle
import SwiftUI
import UserNotifications

/// Window geometry shared by the scene declaration and its unit test.
///
/// A SwiftUI `WindowGroup` with only a minimum frame opens new windows near that
/// minimum, centred, which felt like a quarter-screen popover rather than a
/// browser (#0859 E4). Give a brand-new window a default size that fills most of
/// the visible screen; macOS frame restoration still wins once the user has
/// resized the window, because `.defaultSize` only applies to a window with no
/// saved frame.
enum HubWindowDefaults {
  static let minWidth: CGFloat = 880
  static let minHeight: CGFloat = 520
  /// Fraction of `NSScreen.visibleFrame` a new window occupies. `visibleFrame`
  /// already excludes the menu bar and Dock, so 90% leaves a browser-like
  /// inset without ever covering them.
  static let visibleFrameFill: CGFloat = 0.9

  /// The default content size for a new window, clamped to the minimum size
  /// on a screen too small to fit the fill fraction (or when no screen is
  /// available, as in a unit test).
  static func defaultWindowSize(for visibleFrame: CGRect?) -> CGSize {
    guard let visibleFrame, visibleFrame.width > 0, visibleFrame.height > 0 else {
      return CGSize(width: minWidth, height: minHeight)
    }
    return CGSize(
      width: max(minWidth, visibleFrame.width * visibleFrameFill),
      height: max(minHeight, visibleFrame.height * visibleFrameFill)
    )
  }
}

@main
struct RepoOSHubApp: App {
  @NSApplicationDelegateAdaptor(HubAppDelegate.self) private var appDelegate
  @StateObject private var appState = HubAppState()
  @State private var notificationDelegate = HubNotificationDelegate()
  @State private var updateScheduler: HubUpdateScheduler?
  @State private var memoryPressureMonitor: HubMemoryPressureMonitor?

  var body: some Scene {
    WindowGroup("RepoOS") {
      ContentView()
        .environmentObject(appState)
        .frame(
          minWidth: HubWindowDefaults.minWidth, maxWidth: .infinity,
          minHeight: HubWindowDefaults.minHeight, maxHeight: .infinity
        )
        .preferredColorScheme(appState.hubGlobalPreferences.appearance.colorScheme)
        .background(
          HubWindowAppearanceConfigurator(appearance: appState.hubGlobalPreferences.appearance)
        )
        .onAppear {
          UNUserNotificationCenter.current().delegate = notificationDelegate
          notificationDelegate.requestAuthorizationIfNeeded()
          notificationDelegate.onOpenNavigation = { serverID, path in
            appState.handleHubNotificationOpen(serverID: serverID, path: path)
          }
          notificationDelegate.onOpenUpdateSettings = {
            HubSettingsOpener.open(appState: appState)
          }
          if updateScheduler == nil {
            let scheduler = HubUpdateScheduler(appState: appState, notificationDelegate: notificationDelegate)
            updateScheduler = scheduler
            scheduler.start()
          }
          if memoryPressureMonitor == nil {
            memoryPressureMonitor = HubMemoryPressureMonitor { level in
              appState.applyWorkspaceResidencyMemoryPressure(level)
            }
          }
          appDelegate.setAppearanceOverride(appState.hubGlobalPreferences.appearance)
        }
        .onChange(of: appState.hubGlobalPreferences.appearance) { newValue in
          appDelegate.setAppearanceOverride(newValue)
        }
    }
    // Structural hidden-title window style (#0878): SwiftUI can reset the
    // AppKit `titleVisibility` override while it finalises the scene, which
    // let the WindowGroup title draw over the web content again. The style
    // hides only the title text/bar chrome; the native traffic lights, drag
    // area, and `NSWindow.title` stay intact.
    .windowStyle(.hiddenTitleBar)
    .defaultSize(HubWindowDefaults.defaultWindowSize(for: NSScreen.main?.visibleFrame))
    .commands {
      CommandGroup(after: .appInfo) {
        if let updater = appDelegate.updaterController?.updater {
          CheckForHubUpdatesView(updater: updater)
        } else {
          Button("Check for Updates…") {}.disabled(true)
        }
      }
      CommandGroup(replacing: .appSettings) {
        Button("Settings…") {
          HubSettingsOpener.open(appState: appState)
        }
        .keyboardShortcut(",", modifiers: .command)
      }
      CommandGroup(after: .newItem) {
        Button("Add Server…") {
          appState.presentAddServer()
        }
        .keyboardShortcut("n", modifiers: [.command, .shift])
      }
      CommandMenu("Edit") {
        Button("Find…") {
          appState.workspacePresentFind()
        }
        .keyboardShortcut("f", modifiers: .command)
        .disabled(!appState.workspaceCanUseFind)

        Button("Find Next") {
          appState.workspaceFindNext()
        }
        .keyboardShortcut("g", modifiers: .command)
        .disabled(!appState.workspaceCanUseFind)

        Button("Find Previous") {
          appState.workspaceFindPrevious()
        }
        .keyboardShortcut("g", modifiers: [.command, .shift])
        .disabled(!appState.workspaceCanUseFind)
      }
      CommandMenu("Go") {
        Button("Quick Switcher…") {
          appState.presentCommandPalette()
        }
        .keyboardShortcut("k", modifiers: .command)

        Divider()

        Button("Back") {
          appState.workspaceGoBack()
        }
        .keyboardShortcut("[", modifiers: .command)
        .disabled(!appState.workspaceNavigation.canGoBack)

        Button("Forward") {
          appState.workspaceGoForward()
        }
        .keyboardShortcut("]", modifiers: .command)
        .disabled(!appState.workspaceNavigation.canGoForward)

        Button("Reload") {
          appState.workspaceReload()
        }
        .keyboardShortcut("r", modifiers: .command)

        Divider()

        Button("Next Server Tab") {
          appState.selectAdjacentVisibleTab(forward: true)
        }
        .keyboardShortcut(.tab, modifiers: .control)
        .disabled(appState.hubGlobalPreferences.navigationLayout != .tabs)

        Button("Previous Server Tab") {
          appState.selectAdjacentVisibleTab(forward: false)
        }
        .keyboardShortcut(.tab, modifiers: [.control, .shift])
        .disabled(appState.hubGlobalPreferences.navigationLayout != .tabs)
      }
    }
  }
}

final class CheckForHubUpdatesModel: ObservableObject {
  @Published var canCheck = false

  init(updater: SPUUpdater) {
    updater.publisher(for: \.canCheckForUpdates).assign(to: &$canCheck)
  }
}

struct CheckForHubUpdatesView: View {
  let updater: SPUUpdater
  @ObservedObject private var model: CheckForHubUpdatesModel

  init(updater: SPUUpdater) {
    self.updater = updater
    self.model = CheckForHubUpdatesModel(updater: updater)
  }

  var body: some View {
    Button("Check for Updates…", action: updater.checkForUpdates)
      .disabled(!model.canCheck)
  }
}

final class HubAppDelegate: NSObject, NSApplicationDelegate {
  // Do not start Sparkle until a real release public key has been provisioned.
  let updaterController: SPUStandardUpdaterController? = {
    guard let key = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String,
      let decoded = Data(base64Encoded: key), decoded.count == 32
    else { return nil }
    return SPUStandardUpdaterController(
      startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil
    )
  }()
  private let dockIconAppearance = DockIconAppearanceController()
  private var appKitAppearance: NSAppearance?
  private var hubAppearance: HubAppAppearance = .system
  private var systemAppearanceObserver: NSObjectProtocol?

  func applicationDidFinishLaunching(_ notification: Notification) {
    dockIconAppearance.start()
    systemAppearanceObserver = DistributedNotificationCenter.default().addObserver(
      forName: HubSystemAppearance.themeChangedNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      guard let self, self.hubAppearance == .system else { return }
      self.applyAppKitAppearance()
    }
  }

  func applicationWillTerminate(_ notification: Notification) {
    // XCTest launches the app as a test host. Remove its disposable registry
    // after the test-host process exits so repeated runs do not accumulate it.
    do {
      try ServerRegistryStore.removeXCTestSupportDirectory()
    } catch {
      NSLog("RepoOS Hub could not remove XCTest support directory: %@", error.localizedDescription)
    }
  }

  deinit {
    if let systemAppearanceObserver {
      DistributedNotificationCenter.default().removeObserver(systemAppearanceObserver)
    }
  }

  func setAppearanceOverride(_ appearance: HubAppAppearance) {
    // preferredColorScheme updates SwiftUI content but does not update
    // AppKit-managed title bars or toolbars. Apply the same preference to
    // the application so the complete native shell follows Light/Dark.
    hubAppearance = appearance
    appKitAppearance = appearance.appKitAppearance
    applyAppKitAppearance()
    // A WindowGroup creates its AppKit window asynchronously. Reapply on
    // the next run loop so its title bar and toolbar do not keep the
    // system's previous appearance on first launch.
    DispatchQueue.main.async { [weak self] in
      self?.applyAppKitAppearance()
    }
    dockIconAppearance.appearanceOverride = appearance
  }

  private func applyAppKitAppearance() {
    // Existing SwiftUI-owned windows can retain the appearance they had
    // when they were created. Set it directly as well so title bars and
    // toolbars change immediately alongside the SwiftUI content.
    NSApp.appearance = appKitAppearance
    NSApp.windows.forEach { window in
      window.appearance = appKitAppearance
      window.isOpaque = true
      let backgroundColor = hubAppearance.appKitWindowBackgroundColor(
        systemAppearance: window.effectiveAppearance
      )
      window.backgroundColor = backgroundColor
      window.contentView?.wantsLayer = true
      window.contentView?.layer?.backgroundColor = backgroundColor.cgColor

      // A SwiftUI WindowGroup's toolbar and rounded outer frame are
      // siblings/ancestors of contentView. They do not consistently
      // inherit a changed NSWindow appearance, so set every native
      // frame surface directly. Do not walk into contentView: its
      // WKWebView intentionally follows the system appearance.
      var frameView = window.contentView?.superview
      while let view = frameView {
        view.appearance = appKitAppearance
        view.wantsLayer = true
        view.layer?.backgroundColor = backgroundColor.cgColor
        frameView = view.superview
      }
      applyNativeSurfaceBackgrounds(
        in: window.contentView,
        color: backgroundColor,
        appearance: appKitAppearance
      )
    }
  }
}

/// SwiftUI's WindowGroup may assign its system appearance after the app
/// delegate has finished launching. This host view follows the real NSWindow
/// once AppKit attaches it, making the Hub preference authoritative for its
/// native title bar, toolbar, and sidebar.
private struct HubWindowAppearanceConfigurator: NSViewRepresentable {
  let appearance: HubAppAppearance

  func makeNSView(context: Context) -> HubWindowChromeView {
    HubWindowChromeView(appearance: appearance)
  }

  func updateNSView(_ view: HubWindowChromeView, context: Context) {
    view.hubAppearance = appearance
  }
}

/// Applies the workspace chrome once AppKit actually attaches this view to its
/// window.
///
/// `makeNSView` can run before SwiftUI has assigned the scene's NSWindow (and
/// a one-shot `DispatchQueue.main.async` can still lose that race), which left
/// the WindowGroup's "RepoOS" title visible over the web content (#0878).
/// `viewDidMoveToWindow` is the first point where the window is guaranteed to
/// exist, so the hidden-title chrome is applied there and re-applied whenever
/// SwiftUI updates the appearance.
final class HubWindowChromeView: NSView {
  private var trafficLightCorrectionQueued = false

  var hubAppearance: HubAppAppearance {
    didSet { configureWindow() }
  }

  init(appearance: HubAppAppearance) {
    hubAppearance = appearance
    super.init(frame: .zero)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    configureWindow()
    scheduleTrafficLightCorrection()
  }

  override func layout() {
    super.layout()
    // SwiftUI's NavigationSplitView installs its own toolbar (including an
    // automatic sidebar toggle) after the window first attaches, so hiding
    // it once in `configureWindow` misses it. Re-hide on every layout pass:
    // the 52pt native toolbar row otherwise sits over the tab strip and the
    // page, and its toggle duplicates the sidebar control (#0895).
    if let window {
      hideHubNativeToolbarRow(window)
      HubTrafficLightPositioning.apply(to: window)
      scheduleTrafficLightCorrection()
    }
  }

  private func scheduleTrafficLightCorrection() {
    guard !trafficLightCorrectionQueued else { return }
    trafficLightCorrectionQueued = true
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.trafficLightCorrectionQueued = false
      guard let window = self.window else { return }
      HubTrafficLightPositioning.apply(to: window)
    }
  }

  private func configureWindow() {
    guard let window else { return }
    let appKitAppearance = hubAppearance.appKitAppearance
    window.appearance = appKitAppearance
    configureHubWorkspaceWindowChrome(window)
    window.isOpaque = true
    let backgroundColor = hubAppearance.appKitWindowBackgroundColor(
      systemAppearance: window.effectiveAppearance
    )
    window.backgroundColor = backgroundColor
    window.contentView?.wantsLayer = true
    window.contentView?.layer?.backgroundColor = backgroundColor.cgColor

    var frameView = window.contentView?.superview
    while let view = frameView {
      view.appearance = appKitAppearance
      view.wantsLayer = true
      view.layer?.backgroundColor = backgroundColor.cgColor
      frameView = view.superview
    }
    applyNativeSurfaceBackgrounds(
      in: window.contentView,
      color: backgroundColor,
      appearance: appKitAppearance
    )
  }
}

/// Gives the workspace window a full-height sidebar with no visible titlebar or
/// toolbar row (#0855) while keeping the real native traffic lights in their
/// standard upper-left position (#0857). Dragging, resizing, minimizing, and
/// fullscreen all stay native because this remains a standard titled NSWindow:
/// the title text is hidden, the titlebar is transparent, and the content view
/// extends underneath it. The sidebar toggle and navigation controls live in
/// the sidebar instead of a toolbar.
///
/// This is the AppKit half of the fix; the scene also declares the structural
/// `.windowStyle(.hiddenTitleBar)` because SwiftUI can reset `titleVisibility`
/// while it finalises the window, which let the WindowGroup's "RepoOS" title
/// reappear over the web content (#0878). The native traffic lights, the
/// titlebar drag area, and `NSWindow.title` itself (used by accessibility,
/// Mission Control, and the app switcher) all stay intact — only the drawing
/// of the title is suppressed.
func configureHubWorkspaceWindowChrome(_ window: NSWindow) {
  window.styleMask.insert(.fullSizeContentView)
  // Background dragging would treat the transparent titlebar's hosted tabs
  // as empty window chrome. The tab strip supplies an explicit drag region
  // only in its unoccupied space instead.
  window.isMovableByWindowBackground = false
  window.titleVisibility = .hidden
  window.titlebarAppearsTransparent = true
  window.titlebarSeparatorStyle = .none
  hideHubNativeToolbarRow(window)

  // SwiftUI may hide the standard buttons when a scene's toolbar visibility
  // changes. Keep the window's own close/minimize/fullscreen controls
  // explicitly visible so the transparent titlebar never loses them.
  let standardButtons: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
  for buttonType in standardButtons {
    window.standardWindowButton(buttonType)?.isHidden = false
  }
  HubTrafficLightPositioning.apply(to: window)
}

/// Keep the three native controls aligned to the center of the 40pt tab row.
/// Their initial positions are retained because the appearance configurator
/// runs repeatedly as SwiftUI attaches and lays out the window.
enum HubTrafficLightPositioning {
  static let horizontalAdjustment: CGFloat = 15
  static let verticalAdjustment: CGFloat = -4

  static var correctionTransform: CGAffineTransform {
    CGAffineTransform(translationX: horizontalAdjustment, y: verticalAdjustment)
  }

  /// Reserve space through the translated controls' visual and hit-test edge.
  /// `NSView.frame` remains in AppKit's untransformed titlebar coordinates.
  static func reservedInset(frameMaxX: CGFloat) -> CGFloat {
    max(frameMaxX + horizontalAdjustment + 8, 12)
  }

  static func apply(to window: NSWindow) {
    let types: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
    for type in types {
      guard let button = window.standardWindowButton(type) else { continue }
      // AppKit's titlebar layout manager resets these views' frames, so
      // move the native controls at the layer level after each layout.
      // This keeps drawing and hit testing aligned without accumulating
      // offsets when the window resizes or enters fullscreen.
      button.wantsLayer = true
      button.layer?.setAffineTransform(correctionTransform)
    }
  }
}

/// SwiftUI's identifier for the sidebar toggle it adds to a
/// `NavigationSplitView` toolbar. The Hub supplies its own toggle in the
/// sidebar navigation row, so the system copy must never draw (#0895).
/// Hiding the toolbar row is the primary fix; removing the item as well means
/// a toolbar SwiftUI re-shows later still cannot duplicate the control. If a
/// future macOS renames the identifier the row stays hidden regardless.
enum HubNativeToolbar {
  static let swiftUISidebarToggleItemIdentifier =
    "com.apple.SwiftUI.navigationSplitView.toggleSidebar"
}

/// Hides the native toolbar row, which the Hub never shows, and removes the
/// system sidebar toggle it carries.
///
/// `NSWindow.toolbar` can be nil when the scene is first configured and be
/// installed by SwiftUI moments later, so callers must be able to re-run this
/// (the chrome view does so on every layout pass). Both operations are
/// idempotent and cheap when already applied.
func hideHubNativeToolbarRow(_ window: NSWindow) {
  guard let toolbar = window.toolbar else { return }
  if toolbar.isVisible {
    toolbar.isVisible = false
  }
  for index in toolbar.items.indices.reversed()
  where toolbar.items[index].itemIdentifier.rawValue
    == HubNativeToolbar.swiftUISidebarToggleItemIdentifier
  {
    toolbar.removeItem(at: index)
  }
}

private func applyNativeSurfaceBackgrounds(
  in view: NSView?,
  color: NSColor,
  appearance: NSAppearance?
) {
  guard let view else { return }
  let typeName = String(describing: type(of: view))
  // The workspace web container (page + find bar) manages its own surfaces:
  // the page is pinned to the system appearance and the find bar draws with
  // vibrancy. Painting flat Hub colors over it turns the bar into an
  // unreadable solid strip (#0789, #0795).
  if view is HubServerWebContainerView {
    return
  }
  guard !typeName.contains("WKWebView") else { return }

  // Keep the split-view/frame backing in sync with the selected Hub theme.
  if view is NSVisualEffectView || view is NSSplitView || typeName.contains("NSBlurryAlleywayView")
  {
    view.appearance = appearance
    view.wantsLayer = true
    view.layer?.backgroundColor = color.cgColor
  }

  // NavigationSplitView's leading frame is painted by its clip view rather
  // than by the SwiftUI List. Match that native surface without putting a
  // layer above the list rows themselves.
  if let clipView = view as? NSClipView {
    clipView.drawsBackground = true
    clipView.backgroundColor = color
  }

  view.subviews.forEach { subview in
    applyNativeSurfaceBackgrounds(in: subview, color: color, appearance: appearance)
  }
}

/// App icon variants are regular named assets rather than AppIcon appearances:
/// macOS app-icon catalogs do not assign appearance variants to the Dock icon.
final class DockIconAppearanceController {
  private var appearanceObserver: NSKeyValueObservation?
  var appearanceOverride: HubAppAppearance = .system {
    didSet { updateDockIcon() }
  }

  func start() {
    updateDockIcon()
    appearanceObserver = NSApp.observe(\.effectiveAppearance, options: .new) { [weak self] _, _ in
      self?.updateDockIcon()
    }
  }

  private func updateDockIcon() {
    NSApp.applicationIconImage = NSImage(
      named: Self.assetName(for: NSApp.effectiveAppearance, override: appearanceOverride))
  }

  static func assetName(for appearance: NSAppearance) -> NSImage.Name {
    assetName(for: appearance, override: .system)
  }

  static func assetName(for appearance: NSAppearance, override: HubAppAppearance) -> NSImage.Name {
    switch override {
    case .light:
      return "DockIconLight"
    case .dark:
      return "DockIconDark"
    case .system:
      return appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        ? "DockIconDark" : "DockIconLight"
    }
  }
}
