import Cocoa
import Carbon
import WebKit

private struct DaemonInfo: Decodable {
    let port: Int
}

private struct Savings: Decodable {
    let net: Int
    let percentSaved: Double
    let withoutOneContext: Int?

    var compact: String { Self.short(net) }
    /// "26.8% saved": the share of `total` that was not used.
    var percent: String {
        let p = (abs(percentSaved) * 10).rounded() / 10
        let text = p == p.rounded() ? String(Int(p)) : String(p)
        return text + (percentSaved < 0 ? "% more" : "% saved")
    }
    /// "27%" for the pill, where space is tight; hover shows the full sentence.
    var percentShort: String { (percentSaved < 0 ? "+" : "") + String(Int(abs(percentSaved).rounded())) + "%" }
    /// Tokens that would have been used without OneContext; nil before anything is measured.
    var total: String? { (withoutOneContext ?? 0) > 0 ? Self.short(withoutOneContext ?? 0) : nil }

    static func short(_ value: Int) -> String {
        let n = Double(value)
        guard abs(n) >= 1_000 else { return String(value) }
        if abs(n) >= 999_500_000 {
            let b = (n / 1e9 * 10).rounded() / 10
            return (b == b.rounded() ? String(Int(b)) : String(b)) + "B"
        }
        let unit = abs(n) >= 1_000_000 ? 1_000_000.0 : 1_000.0
        let rounded = (n / unit * 10).rounded() / 10
        let digits = abs(rounded) < 10 && rounded != rounded.rounded()
            ? String(rounded) : String(Int(rounded.rounded()))
        return digits + (unit == 1_000 ? "k" : "M")
    }
}

private struct Reply: Decodable {
    let enabled: Bool
    let savings: Savings?
    let pagesSynced: Int?
}

// The local daemon never redirects. Keep requests on loopback even if another
// process has taken its port.
private final class LocalOnly: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

// MARK: - Obsidian Ledger palette

private enum Ledger {
    static func hex(_ v: UInt32) -> NSColor {
        NSColor(srgbRed: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255,
                blue: CGFloat(v & 0xff) / 255, alpha: 1)
    }
    static let ink = hex(0x0a0a0b)
    static let border = hex(0x2c2c32)
    static let divider = hex(0x232327)
    static let hover = hex(0x16161a)
    static let bone = hex(0xededed)
    static let sage = hex(0x7ea895)
    static let ash = hex(0x8e8e96)
    static let dim = hex(0x5a5a62)

    static func mono(_ size: CGFloat, _ weight: NSFont.Weight = .medium) -> NSFont {
        NSFont.monospacedSystemFont(ofSize: size, weight: weight)
    }

    static func text(_ parts: [(String, NSColor)], font: NSFont, kern: CGFloat = 0.4) -> NSAttributedString {
        let para = NSMutableParagraphStyle()
        para.alignment = .center
        para.lineBreakMode = .byClipping
        let out = NSMutableAttributedString()
        for (s, color) in parts {
            out.append(NSAttributedString(string: s, attributes: [
                .font: font, .foregroundColor: color, .kern: kern, .paragraphStyle: para,
            ]))
        }
        return out
    }
}

// MARK: - Floating windows

/// Borderless panel that floats above every Space, including full-screen apps.
/// The pill never becomes key, so it never takes keyboard focus from the app you are in.
/// The popup becomes key and activates this app: macOS sends pinches and keys to the active app only.
private final class FloatingPanel: NSPanel {
    var keyable = false
    var onCancel: (() -> Void)?
    var onPress: (() -> Void)?

    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown { onPress?() }
        super.sendEvent(event)
    }
    override var canBecomeKey: Bool { keyable }
    override var canBecomeMain: Bool { false }
    override func cancelOperation(_ sender: Any?) { onCancel?() }

    static func make(size: NSSize, keyable: Bool, behavior: NSWindow.CollectionBehavior, resizable: Bool = false) -> FloatingPanel {
        let mask: NSWindow.StyleMask = resizable ? [.borderless, .nonactivatingPanel, .resizable] : [.borderless, .nonactivatingPanel]
        let panel = FloatingPanel(contentRect: NSRect(origin: .zero, size: size),
                                  styleMask: mask,
                                  backing: .buffered, defer: false)
        panel.keyable = keyable
        panel.level = .statusBar
        panel.collectionBehavior = behavior
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = !keyable
        panel.isFloatingPanel = true
        panel.isMovable = false
        panel.isReleasedWhenClosed = false
        panel.animationBehavior = .none
        return panel
    }
}

/// Square 1px-bordered matte surface. Dragging any non-button area moves its window.
private final class LedgerSurface: NSView {
    var draggable = false
    var onDrag: (() -> Void)?
    var onDragEnd: (() -> Void)?
    var onRightClick: ((NSEvent) -> Void)?
    private var grabbed: (mouse: NSPoint, origin: NSPoint)?

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.backgroundColor = Ledger.ink.cgColor
        layer?.borderColor = Ledger.border.cgColor
        layer?.borderWidth = 1
        layer?.cornerRadius = 0
        layer?.masksToBounds = true
    }
    required init?(coder: NSCoder) { nil }

    override var isFlipped: Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func rightMouseDown(with event: NSEvent) {
        onRightClick?(event)
    }

    override func mouseDown(with event: NSEvent) {
        guard draggable, let window else { return }
        grabbed = (NSEvent.mouseLocation, window.frame.origin)
    }

    override func mouseDragged(with event: NSEvent) {
        guard let grabbed, let window else { return }
        let now = NSEvent.mouseLocation
        window.setFrameOrigin(NSPoint(x: grabbed.origin.x + now.x - grabbed.mouse.x,
                                      y: grabbed.origin.y + now.y - grabbed.mouse.y))
        onDrag?()
    }

    override func mouseUp(with event: NSEvent) {
        guard grabbed != nil else { return }
        grabbed = nil
        onDragEnd?()
    }
}

/// Compact edge-docked 1C tab shown when the pill is collapsed. Click expands; drag repositions vertically.
private final class PeekTabView: NSView {
    var onExpand: (() -> Void)?
    var onDragEnd: (() -> Void)?
    var onRightClick: ((NSEvent) -> Void)?
    var onHover: ((Bool) -> Void)?
    var active = true { didSet { needsDisplay = true } }
    var dockLeft = false { didSet { needsDisplay = true } }
    private var hovering = false { didSet { needsDisplay = true } }
    private var tracking: NSTrackingArea?
    private var grabbed: (mouse: NSPoint, origin: NSPoint, moved: Bool)?
    var isGrabbed: Bool { grabbed != nil }

    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero,
                                  options: [.mouseEnteredAndExited, .cursorUpdate, .activeAlways, .inVisibleRect],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        tracking = area
    }

    override func mouseEntered(with event: NSEvent) { hovering = true; NSCursor.pointingHand.set(); onHover?(true) }
    override func mouseExited(with event: NSEvent) { hovering = false; NSCursor.arrow.set(); onHover?(false) }
    override func cursorUpdate(with event: NSEvent) { NSCursor.pointingHand.set() }
    override func rightMouseDown(with event: NSEvent) { onRightClick?(event) }

    override func mouseDown(with event: NSEvent) {
        guard let window else { return }
        grabbed = (NSEvent.mouseLocation, window.frame.origin, false)
    }

    override func mouseDragged(with event: NSEvent) {
        guard var g = grabbed, let window else { return }
        let now = NSEvent.mouseLocation
        let dx = now.x - g.mouse.x, dy = now.y - g.mouse.y
        if !g.moved && hypot(dx, dy) > 4 { g.moved = true; grabbed = g }
        if g.moved {
            window.setFrameOrigin(NSPoint(x: g.origin.x + dx, y: g.origin.y + dy))
        }
    }

    override func mouseUp(with event: NSEvent) {
        guard let g = grabbed else { return }
        grabbed = nil
        if g.moved { onDragEnd?() } else { onExpand?() }
    }

    override func draw(_ dirtyRect: NSRect) {
        (hovering ? Ledger.hover : Ledger.ink).setFill()
        bounds.fill()
        // 2px sage/ash status bar along the inner edge facing the screen
        (active ? Ledger.sage : Ledger.ash).setFill()
        let barX: CGFloat = dockLeft ? bounds.width - 3 : 1
        NSRect(x: barX, y: 1, width: 2, height: bounds.height - 2).fill()
        let mark = NSAttributedString(string: "1C", attributes: [
            .font: Ledger.mono(11, .bold),
            .foregroundColor: active ? Ledger.bone : Ledger.ash,
            .kern: 0.4,
        ])
        let size = mark.size()
        let offsetX: CGFloat = dockLeft ? -1 : 1
        mark.draw(at: NSPoint(x: (bounds.width - size.width) / 2 + offsetX, y: (bounds.height - size.height) / 2))
    }
}

/// Decorative views pass every click through to the draggable surface below.
private class PassThroughView: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

private final class Divider: PassThroughView {
    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.backgroundColor = Ledger.divider.cgColor
    }
    required init?(coder: NSCoder) { nil }
}

/// Drag grip (2 x 3 square dots) followed by the 1C mark.
private final class GripMark: PassThroughView {
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        Ledger.dim.setFill()
        let top = (bounds.height - 10) / 2
        for row in 0..<3 {
            for col in 0..<2 {
                NSRect(x: 10 + CGFloat(col) * 4, y: top + CGFloat(row) * 4, width: 2, height: 2).fill()
            }
        }
        let mark = NSAttributedString(string: "1C", attributes: [
            .font: Ledger.mono(11.5, .bold), .foregroundColor: Ledger.bone, .kern: 0.6,
        ])
        let size = mark.size()
        mark.draw(at: NSPoint(x: 22, y: (bounds.height - size.height) / 2))
    }
}

/// Flat, square, focus-free button with a subtle hover surface and pointer cursor.
private final class LedgerButton: NSButton {
    private var hovering = false { didSet { paintHover() } }
    private var tracking: NSTrackingArea?

    override init(frame: NSRect) {
        super.init(frame: frame)
        isBordered = false
        bezelStyle = .regularSquare
        setButtonType(.momentaryChange)
        focusRingType = .none
        refusesFirstResponder = true
        imagePosition = .noImage
        wantsLayer = true
        layer?.cornerRadius = 0
        (cell as? NSButtonCell)?.highlightsBy = []
        (cell as? NSButtonCell)?.showsStateBy = []
    }
    required init?(coder: NSCoder) { nil }

    override var acceptsFirstResponder: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override var isEnabled: Bool { didSet { paintHover() } }
    override func rightMouseDown(with event: NSEvent) { superview?.rightMouseDown(with: event) }

    func label(_ text: NSAttributedString) { attributedTitle = text }

    private func paintHover() {
        layer?.backgroundColor = (hovering && isEnabled ? Ledger.hover : NSColor.clear).cgColor
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero,
                                  options: [.mouseEnteredAndExited, .cursorUpdate, .activeAlways, .inVisibleRect],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        tracking = area
    }

    override func mouseEntered(with event: NSEvent) {
        hovering = true
        if isEnabled { NSCursor.pointingHand.set() }
    }
    override func mouseExited(with event: NSEvent) {
        hovering = false
        NSCursor.arrow.set()
    }
    override func cursorUpdate(with event: NSEvent) {
        (isEnabled ? NSCursor.pointingHand : NSCursor.arrow).set()
    }
}

/// Receives the page's `window.webkit.messageHandlers.onecontext` posts without retaining the app.
@MainActor
private final class BridgeProxy: NSObject, WKScriptMessageHandler {
    weak var owner: OneContextBar?
    init(owner: OneContextBar) { self.owner = owner }
    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        owner?.bridge(message)
    }
}

// MARK: - App

@MainActor
private final class OneContextBar: NSObject, NSApplicationDelegate, NSMenuDelegate, WKNavigationDelegate, WKUIDelegate {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let menu = NSMenu()
    private let summary = NSMenuItem()
    private let detail = NSMenuItem()
    private let switchItem = NSMenuItem()
    private let refreshItem = NSMenuItem()
    private let startItem = NSMenuItem()
    private let hudItem = NSMenuItem()
    private let collapseItem = NSMenuItem()
    private let resetItem = NSMenuItem()
    private let shareItem = NSMenuItem()
    private let graphItem = NSMenuItem()
    private let session = URLSession(configuration: .ephemeral, delegate: LocalOnly(), delegateQueue: nil)
    private let defaults = UserDefaults.standard
    private var timer: Timer?
    private var request: Task<Void, Never>?
    private var flash: Task<Void, Never>?
    private var starting = false
    private var changing = false
    private var refreshing = false
    private var refreshed = false
    private var online = false
    private var enabled = true
    private var savings = Savings(net: 0, percentSaved: 0, withoutOneContext: nil)
    private var pagesSynced: Int?
    private var failure: String?
    private var lastPoll = Date.distantPast
    private var tuckTask: Task<Void, Never>?
    private var peekRevealedX: CGFloat? // set while the collapsed tab is tucked behind the edge
    private var seenOnline = false // auto-start only until the daemon has answered once (respects a later `daemon stop`)

    // Floating HUD pill
    private static let pillSize = NSSize(width: 314, height: 34)
    private static let collapsedSize = NSSize(width: 34, height: 34)
    // The popup opens compact on the Data view (Graph and Share are one tab away); edge-resizable, a resize is kept for the session.
    private static let defaultPopupSize = NSSize(width: 660, height: 480)
    private static let minPopupSize = NSSize(width: 520, height: 400)
    private var popupSize = OneContextBar.defaultPopupSize
    private var popupShare = false // false: Data view (/?hud=1), true: savings card (/?share=1&hud=1)
    private var pill: FloatingPanel?
    private var pillSurface: LedgerSurface?
    private var expandedViews: [NSView] = []
    private let peekTab = PeekTabView(frame: .zero)
    private let savingsButton = LedgerButton(frame: .zero)
    private let toggleButton = LedgerButton(frame: .zero)
    private let refreshButton = LedgerButton(frame: .zero)
    private let collapseButton = LedgerButton(frame: .zero)
    private var hotKeyRef: EventHotKeyRef?
    private var hotKeyHandler: EventHandlerRef?
    private static weak var shared: OneContextBar?

    // Native share popup
    private var popup: FloatingPanel?
    private var gestureMonitor: Any?
    private var previousApp: NSRunningApplication? // gets the focus back when the popup closes
    private var webView: WKWebView?

    private static func setting(_ key: String) -> String? {
        Bundle.main.object(forInfoDictionaryKey: "OneContext" + key) as? String
    }

    private let home: URL = {
        if let path = setting("Home") ?? ProcessInfo.processInfo.environment["ONECONTEXT_HOME"] {
            return URL(fileURLWithPath: path, isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".onecontext")
    }()

    private var port: Int {
        if let data = try? Data(contentsOf: home.appendingPathComponent("daemon.json")),
           let info = try? JSONDecoder().decode(DaemonInfo.self, from: data),
           (1...65535).contains(info.port) { return info.port }
        return 41973
    }

    private var origin: String { "http://127.0.0.1:\(port)" }

    private var hudVisible: Bool {
        get { defaults.object(forKey: "hudVisible") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "hudVisible") }
    }

    private var hudCollapsed: Bool {
        get { defaults.object(forKey: "hudCollapsed") as? Bool ?? false }
        set { defaults.set(newValue, forKey: "hudCollapsed") }
    }

    private var hudDockLeft: Bool {
        get { defaults.object(forKey: "hudDockLeft") as? Bool ?? false }
        set { defaults.set(newValue, forKey: "hudDockLeft") }
    }

    private var currentPillSize: NSSize { hudCollapsed ? Self.collapsedSize : Self.pillSize }

    private var popupVisible: Bool { popup?.isVisible ?? false }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // One bar per bundle: a login item and `onecontext menubar` never stack two pills.
        let me = ProcessInfo.processInfo.processIdentifier
        if let id = Bundle.main.bundleIdentifier,
           NSRunningApplication.runningApplications(withBundleIdentifier: id).contains(where: {
               $0.processIdentifier != me
                   && $0.bundleURL?.standardizedFileURL == Bundle.main.bundleURL.standardizedFileURL
           }) {
            NSApp.terminate(nil)
            return
        }
        menu.autoenablesItems = false
        menu.delegate = self
        item.menu = menu
        menu.addItem(summary)
        menu.addItem(detail)
        summary.isEnabled = false
        detail.isEnabled = false
        menu.addItem(.separator())
        add(switchItem, "OneContext: ON", #selector(toggle))
        add(refreshItem, "↻ Refresh Now", #selector(refresh), key: "r")
        add(startItem, "Start Daemon", #selector(startDaemon))
        menu.addItem(.separator())
        add(hudItem, "Hide Floating HUD  ⌥⇧O", #selector(toggleHud), key: "h")
        add(collapseItem, "Collapse to Edge", #selector(toggleCollapse))
        add(resetItem, "Reset HUD Position", #selector(resetHud))
        menu.addItem(.separator())
        add(shareItem, "Share Savings Card on X...", #selector(share))
        add(graphItem, "Open Knowledge Graph", #selector(graph), key: "g")
        menu.addItem(.separator())
        add(NSMenuItem(), "Quit OneContext Bar", #selector(quit), key: "q")
        Self.shared = self
        registerGlobalHotKey()
        if CommandLine.arguments.contains("--show") { hudVisible = true; hudCollapsed = false }
        buildPill()
        render()
        poll()
        // Ticks every 3 s: an offline pill notices a daemon coming back within seconds; online it still polls every 15 s.
        let timer = Timer(timeInterval: 3, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        NotificationCenter.default.addObserver(self, selector: #selector(screensChanged),
                                               name: NSApplication.didChangeScreenParametersNotification, object: nil)
    }

    /// `onecontext start` (or opening the app again) while the bar runs: unhide and unfold it.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        hudVisible = true
        hudCollapsed = false
        applyPillLayout(repositionForCollapse: false)
        pill?.orderFrontRegardless()
        render()
        return false
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let hotKeyRef { UnregisterEventHotKey(hotKeyRef) }
        if let hotKeyHandler { RemoveEventHandler(hotKeyHandler) }
    }

    /// Global Option+Shift+O hotkey (Carbon RegisterEventHotKey: works across Full-Screen spaces with zero Accessibility prompt).
    private func registerGlobalHotKey() {
        var eventSpec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let callback: EventHandlerUPP = { _, _, _ in
            Task { @MainActor in OneContextBar.shared?.toggleHudFromHotKey() }
            return noErr
        }
        InstallEventHandler(GetEventDispatcherTarget(), callback, 1, &eventSpec, nil, &hotKeyHandler)
        let hotKeyID = EventHotKeyID(signature: 0x4F434844, id: 1) // 'OCHD'
        RegisterEventHotKey(UInt32(kVK_ANSI_O), UInt32(optionKey | shiftKey), hotKeyID, GetEventDispatcherTarget(), 0, &hotKeyRef)
    }

    private func toggleHudFromHotKey() {
        if !hudVisible {
            hudVisible = true
            hudCollapsed = false
            applyPillLayout(repositionForCollapse: false)
            pill?.orderFrontRegardless()
        } else if hudCollapsed {
            setCollapsed(false)
        } else {
            hudVisible = false
            hidePopup()
            pill?.orderOut(nil)
        }
        render()
    }

    func menuWillOpen(_ menu: NSMenu) { poll() }

    private func add(_ row: NSMenuItem, _ title: String, _ action: Selector, key: String = "") {
        row.title = title
        row.target = self
        row.action = action
        row.keyEquivalent = key
        menu.addItem(row)
    }

    // MARK: Pill

    private func buildPill() {
        let size = Self.pillSize
        let panel = FloatingPanel.make(size: size, keyable: false,
                                       behavior: [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle])
        let surface = LedgerSurface(frame: NSRect(origin: .zero, size: size))
        surface.draggable = true
        surface.onDrag = { [weak self] in self?.placePopup() }
        surface.onDragEnd = { [weak self] in self?.pillMoved() }
        surface.onRightClick = { [weak self] event in self?.showPillContextMenu(event) }
        surface.setAccessibilityLabel("OneContext floating savings pill")

        let h = size.height
        let grip = GripMark(frame: NSRect(x: 0, y: 0, width: 46, height: h))
        surface.addSubview(grip)
        savingsButton.frame = NSRect(x: 46, y: 1, width: 156, height: h - 2)
        toggleButton.frame = NSRect(x: 203, y: 1, width: 47, height: h - 2)
        refreshButton.frame = NSRect(x: 251, y: 1, width: 31, height: h - 2)
        collapseButton.frame = NSRect(x: 283, y: 1, width: 30, height: h - 2)
        var divs: [NSView] = []
        for divider in [202, 250, 282] as [CGFloat] {
            let d = Divider(frame: NSRect(x: divider, y: 0, width: 1, height: h))
            surface.addSubview(d)
            divs.append(d)
        }
        for (button, action, tip) in [
            (savingsButton, #selector(togglePopup), "Show your savings card"),
            (toggleButton, #selector(toggle), "Pause or resume OneContext"),
            (refreshButton, #selector(refresh), "Refresh vaults and savings"),
            (collapseButton, #selector(toggleCollapse), "Collapse to screen edge"),
        ] {
            button.target = self
            button.action = action
            button.toolTip = tip
            surface.addSubview(button)
        }
        expandedViews = [grip, savingsButton, toggleButton, refreshButton, collapseButton] + divs

        peekTab.frame = NSRect(origin: .zero, size: Self.collapsedSize)
        peekTab.onExpand = { [weak self] in self?.setCollapsed(false) }
        peekTab.onDragEnd = { [weak self] in self?.peekMoved() }
        peekTab.onRightClick = { [weak self] event in self?.showPillContextMenu(event) }
        peekTab.onHover = { [weak self] inside in
            if inside { self?.revealPeek() } else { self?.scheduleTuck() }
        }
        peekTab.toolTip = "Click to expand OneContext pill (drag to move along edge, ⌥⇧O to hide)"
        peekTab.setAccessibilityLabel("Expand OneContext floating pill")
        peekTab.isHidden = true
        surface.addSubview(peekTab)

        panel.contentView = surface
        pill = panel
        pillSurface = surface
        let initial = savedPillOrigin() ?? defaultPillOrigin()
        panel.setFrame(NSRect(origin: clampedPillOrigin(initial, size: currentPillSize), size: currentPillSize), display: false)
        applyPillLayout(repositionForCollapse: false)
        if hudVisible { panel.orderFrontRegardless() }
    }

    private func showPillContextMenu(_ event: NSEvent) {
        let ctx = NSMenu()
        ctx.autoenablesItems = false
        let addRow = { (title: String, action: Selector, enabled: Bool) in
            let row = NSMenuItem(title: title, action: action, keyEquivalent: "")
            row.target = self
            row.isEnabled = enabled
            ctx.addItem(row)
        }
        addRow(hudCollapsed ? "Expand Pill" : "Collapse to Edge", #selector(toggleCollapse), true)
        addRow("Hide Completely  ⌥⇧O", #selector(toggleHud), true)
        ctx.addItem(.separator())
        if online {
            addRow(enabled ? "OneContext: ON (Pause)" : "OneContext: OFF (Resume)", #selector(toggle), !changing)
            addRow("↻ Refresh Now", #selector(refresh), !refreshing && !starting)
        } else {
            addRow(starting ? "Starting Daemon…" : "Start Daemon", #selector(startDaemon), !starting)
        }
        ctx.addItem(.separator())
        addRow("Share Savings Card on X...", #selector(share), online)
        addRow("Open Knowledge Graph", #selector(graph), online)
        addRow("Reset Position", #selector(resetHud), true)
        if let view = pillSurface {
            NSMenu.popUpContextMenu(ctx, with: event, for: view)
        }
    }

    private func screenFor(_ rect: NSRect) -> NSScreen? {
        let screens = NSScreen.screens
        return screens.first(where: { $0.frame.intersects(rect) }) ?? NSScreen.main ?? screens.first
    }

    private func savedPillOrigin() -> NSPoint? {
        guard defaults.object(forKey: "hudX") != nil, defaults.object(forKey: "hudY") != nil else { return nil }
        return NSPoint(x: defaults.double(forKey: "hudX"), y: defaults.double(forKey: "hudY"))
    }

    private func defaultPillOrigin() -> NSPoint {
        let visible = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        return NSPoint(x: visible.maxX - Self.pillSize.width - 16, y: visible.maxY - 56)
    }

    /// Keep the whole pill on whichever screen it overlaps, or on the main screen when it is lost.
    private func clampedPillOrigin(_ origin: NSPoint, size: NSSize? = nil) -> NSPoint {
        let sz = size ?? currentPillSize
        let rect = NSRect(origin: origin, size: sz)
        guard let visible = screenFor(rect)?.visibleFrame else { return origin }
        let pad: CGFloat = 0 // the tab and the bar both sit flush against the screen edge
        let x = min(max(origin.x, visible.minX + pad), visible.maxX - sz.width - pad)
        let y = min(max(origin.y, visible.minY + 4), visible.maxY - sz.height - 4)
        return NSPoint(x: x.rounded(), y: y.rounded())
    }

    private func applyPillLayout(repositionForCollapse: Bool) {
        guard let pill, let surface = pillSurface else { return }
        tuckTask?.cancel()
        peekRevealedX = nil // the frame below is always computed from the on-screen position
        let collapsed = hudCollapsed
        for view in expandedViews { view.isHidden = collapsed }
        peekTab.isHidden = !collapsed
        surface.draggable = !collapsed
        let targetSize = collapsed ? Self.collapsedSize : Self.pillSize
        var targetOrigin = pill.frame.origin
        if repositionForCollapse, let visible = screenFor(pill.frame)?.visibleFrame {
            if collapsed {
                // Snap flush to nearest horizontal screen edge while keeping exact vertical Y
                let centerX = pill.frame.midX
                let left = (centerX - visible.minX) < (visible.maxX - centerX)
                hudDockLeft = left
                targetOrigin.x = left ? visible.minX : (visible.maxX - Self.collapsedSize.width)
            } else {
                // Expand flush against whichever edge the tab was docked on, so the bar stays stuck to the edge
                targetOrigin.x = hudDockLeft ? visible.minX : (visible.maxX - Self.pillSize.width)
            }
        }
        let clamped = clampedPillOrigin(targetOrigin, size: targetSize)
        pill.setFrame(NSRect(origin: clamped, size: targetSize), display: true)
        surface.frame = NSRect(origin: .zero, size: targetSize)
        peekTab.frame = NSRect(origin: .zero, size: Self.collapsedSize)
        peekTab.dockLeft = hudDockLeft
        defaults.set(Double(clamped.x), forKey: "hudX")
        defaults.set(Double(clamped.y), forKey: "hudY")
        placePopup()
        if collapsed { scheduleTuck(after: 1.0) }
    }

    // MARK: Edge tuck
    // Collapsed, the 1C tab slips behind the screen edge leaving a thin sliver (with its status line); pointing at
    // the sliver slides it out, leaving it tucks it back in.

    private static let peekSliver: CGFloat = 7

    private func scheduleTuck(after delay: Double = 0.6) {
        tuckTask?.cancel()
        guard hudCollapsed else { return }
        tuckTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.tuckPeek()
        }
    }

    private func tuckPeek() {
        guard hudCollapsed, hudVisible, peekRevealedX == nil, let pill, !peekTab.isGrabbed else { return }
        if pill.frame.contains(NSEvent.mouseLocation) { return } // still pointed at: wait for the exit
        guard let screen = screenFor(pill.frame) else { return }
        let edge = screen.frame, w = pill.frame.width
        // Only at an outer edge: when another display continues past it, tucking would move the tab onto that display.
        let probe = NSPoint(x: hudDockLeft ? edge.minX - 2 : edge.maxX + 2, y: pill.frame.midY)
        if NSScreen.screens.contains(where: { $0 != screen && $0.frame.contains(probe) }) { return }
        peekRevealedX = pill.frame.origin.x
        slidePill(to: hudDockLeft ? edge.minX - (w - Self.peekSliver) : edge.maxX - Self.peekSliver)
    }

    private func revealPeek() {
        tuckTask?.cancel()
        guard let x = peekRevealedX else { return }
        peekRevealedX = nil
        slidePill(to: x)
    }

    private func slidePill(to x: CGFloat) {
        guard let pill else { return }
        let target = NSRect(origin: NSPoint(x: x.rounded(), y: pill.frame.origin.y), size: pill.frame.size)
        if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            pill.setFrame(target, display: true)
            return
        }
        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0.16
            ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
            pill.animator().setFrame(target, display: true)
        }
    }

    private func setCollapsed(_ collapsed: Bool) {
        guard hudCollapsed != collapsed else { return }
        if collapsed { hidePopup() }
        hudCollapsed = collapsed
        applyPillLayout(repositionForCollapse: true)
        render()
    }

    /// Opening the full graph gets everything out of the way: the popup closes and the bar folds back to its edge tab.
    private func minimizeForGraph() {
        hidePopup()
        if hudVisible { setCollapsed(true) }
    }

    @objc private func toggleCollapse() {
        if !hudVisible {
            hudVisible = true
            hudCollapsed = false
            applyPillLayout(repositionForCollapse: false)
            pill?.orderFrontRegardless()
            render()
            return
        }
        setCollapsed(!hudCollapsed)
    }

    private func pillMoved() {
        guard let pill else { return }
        let origin = clampedPillOrigin(pill.frame.origin, size: Self.pillSize)
        pill.setFrameOrigin(origin)
        if let visible = screenFor(pill.frame)?.visibleFrame {
            hudDockLeft = (pill.frame.midX - visible.minX) < (visible.maxX - pill.frame.midX)
        }
        defaults.set(Double(origin.x), forKey: "hudX")
        defaults.set(Double(origin.y), forKey: "hudY")
        placePopup()
        renderPill()
    }

    private func peekMoved() {
        guard let pill, let visible = screenFor(pill.frame)?.visibleFrame else { return }
        let left = (pill.frame.midX - visible.minX) < (visible.maxX - pill.frame.midX)
        hudDockLeft = left
        peekTab.dockLeft = left
        let snapped = clampedPillOrigin(NSPoint(x: left ? visible.minX : (visible.maxX - Self.collapsedSize.width),
                                                y: pill.frame.origin.y), size: Self.collapsedSize)
        pill.setFrameOrigin(snapped)
        peekRevealedX = nil
        defaults.set(Double(snapped.x), forKey: "hudX")
        defaults.set(Double(snapped.y), forKey: "hudY")
        scheduleTuck()
    }

    @objc private func screensChanged() {
        guard let pill else { return }
        let origin = peekRevealedX.map { NSPoint(x: $0, y: pill.frame.origin.y) } ?? pill.frame.origin
        peekRevealedX = nil
        pill.setFrameOrigin(clampedPillOrigin(origin, size: currentPillSize))
        placePopup()
        if hudCollapsed { scheduleTuck() }
    }

    @objc private func toggleHud() {
        hudVisible.toggle()
        if hudVisible {
            pill?.orderFrontRegardless()
        } else {
            hidePopup()
            pill?.orderOut(nil)
        }
        render()
    }

    @objc private func resetHud() {
        defaults.removeObject(forKey: "hudX")
        defaults.removeObject(forKey: "hudY")
        hudCollapsed = false
        hudDockLeft = false
        popupSize = Self.defaultPopupSize
        hudVisible = true
        if let pill {
            let origin = clampedPillOrigin(defaultPillOrigin(), size: Self.pillSize)
            pill.setFrame(NSRect(origin: origin, size: Self.pillSize), display: true)
            applyPillLayout(repositionForCollapse: false)
            pill.orderFrontRegardless()
        }
        render()
    }

    // MARK: Rendering

    // Keep the same menu items under the pointer while asynchronous polls finish.
    private func render() {
        let state = enabled ? "Active" : "Paused"
        let title = online ? (enabled ? savings.percentShort + " · 7d" : "OFF") : "offline"
        item.button?.title = "1C · \(title)"
        summary.title = online ? savings.percent + (savings.total.map { " out of \($0) tokens" } ?? "") + ", last 7 days" + " · \(state)"
            : (starting ? "Starting daemon…" : "OneContext is offline")
        item.button?.toolTip = summary.title
        item.button?.setAccessibilityLabel("OneContext, " + summary.title)
        detail.title = failure ?? pagesSynced.map({ "\($0) pages synced" }) ?? ""
        detail.isHidden = detail.title.isEmpty
        switchItem.title = enabled ? "OneContext: ON" : "OneContext: OFF"
        switchItem.isHidden = !online
        refreshItem.isHidden = !online
        switchItem.isEnabled = !changing
        refreshItem.isEnabled = !changing
        startItem.isHidden = online
        startItem.isEnabled = !starting
        hudItem.title = hudVisible ? "Hide Floating HUD  ⌥⇧O" : "Show Floating HUD  ⌥⇧O"
        collapseItem.title = hudCollapsed ? "Expand Floating HUD" : "Collapse to Edge"
        collapseItem.isHidden = !hudVisible
        graphItem.isEnabled = online
        shareItem.isEnabled = online
        renderPill()
    }

    private func renderPill() {
        let on = online && enabled
        let readout: String = online ? savings.percentShort + (savings.total.map { " of \($0)" } ?? " saved") + " · 7d" : (starting ? "starting…" : "offline")
        savingsButton.label(Ledger.text([
            (on ? "■ " : "□ ", on ? Ledger.sage : Ledger.ash),
            (readout, on ? Ledger.bone : Ledger.ash),
        ], font: Ledger.mono(12, .medium)))
        savingsButton.toolTip = online ? savings.percent + (savings.total.map { " out of \($0) tokens" } ?? "") + ", last 7 days" : readout
        savingsButton.setAccessibilityLabel(online ? savings.percent + (savings.total.map { " out of \($0) tokens" } ?? "") + ", last 7 days" + ". Show the share card" : readout)

        let toggleText = online ? (enabled ? "ON" : "OFF") : (starting ? "…" : "START")
        let toggleTint = online ? (enabled ? Ledger.sage : Ledger.ash) : (starting ? Ledger.dim : Ledger.bone)
        toggleButton.label(Ledger.text([(toggleText, toggleTint)], font: Ledger.mono(online ? 11 : 10, .semibold), kern: online ? 1.2 : 0.4))
        toggleButton.isEnabled = online ? !changing : !starting
        toggleButton.toolTip = online ? "Pause or resume OneContext" : "Start the OneContext daemon"
        toggleButton.setAccessibilityLabel(!online ? "Start the OneContext daemon"
            : enabled ? "OneContext is on. Pause it" : "OneContext is paused. Resume it")

        let glyph = refreshed ? "✓" : "↻"
        let tint = refreshed ? Ledger.sage : refreshing ? Ledger.dim : Ledger.bone
        refreshButton.label(Ledger.text([(glyph, tint)], font: NSFont.systemFont(ofSize: 14, weight: .medium), kern: 0))
        refreshButton.isEnabled = !refreshing && !starting
        refreshButton.toolTip = online ? "Refresh vaults and savings" : "Start the OneContext daemon"
        refreshButton.setAccessibilityLabel(online ? "Refresh savings" : "Start the OneContext daemon")

        let chevron = hudDockLeft ? "‹" : "›"
        collapseButton.label(Ledger.text([(chevron, Ledger.ash)], font: NSFont.systemFont(ofSize: 16, weight: .regular), kern: 0))
        collapseButton.setAccessibilityLabel("Collapse floating pill to screen edge")
        peekTab.active = on
        peekTab.dockLeft = hudDockLeft
        pill?.contentView?.toolTip = summary.title
    }

    // MARK: Daemon API

    @objc private func tick() {
        if online && Date().timeIntervalSince(lastPoll) < 15 { return }
        poll()
    }

    @objc private func poll() {
        guard request == nil, !starting else { return }
        lastPoll = Date()
        fetch("/api/savings?range=7d") // every number in the bar and menu bar covers the last 7 days
    }

    @objc private func toggle() {
        // Offline, this is the obvious "start" control (it reads START), not a dead ON button.
        guard online else { if !starting { startDaemon() }; return }
        guard !changing else { return }
        let previous = enabled
        enabled.toggle() // optimistic: pill and menu bar flip at once, the reply confirms or rolls back
        fetch("/api/toggle", body: ["enabled": enabled], rollback: previous)
    }

    @objc private func refresh() {
        guard online else { startDaemon(); return }
        guard !changing else { return }
        refreshing = true
        refreshed = false
        flash?.cancel()
        fetch("/api/refresh", body: [:])
    }

    private func fetch(_ path: String, body: [String: Bool]? = nil, rollback: Bool? = nil) {
        guard !changing else { return }
        request?.cancel()
        let base = origin
        guard let url = URL(string: base + path) else { return }
        var query = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData,
                               timeoutInterval: path == "/api/refresh" ? 30 : 2)
        if let body {
            changing = true
            query.httpMethod = "POST"
            query.setValue(base, forHTTPHeaderField: "Origin")
            query.setValue("application/json", forHTTPHeaderField: "Content-Type")
            query.httpBody = try? JSONEncoder().encode(body)
        }
        render()
        request = Task {
            var succeeded = false
            defer {
                if !Task.isCancelled {
                    changing = false
                    request = nil
                    if path == "/api/refresh" { finishRefresh(succeeded) }
                    if !succeeded, let rollback { enabled = rollback }
                    render()
                    if succeeded, body != nil { syncPopup() }
                }
            }
            do {
                let (data, response) = try await session.data(for: query)
                try Task.checkCancellation()
                guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                    failure = "Request failed. Check the daemon version."
                    return
                }
                let decoder = JSONDecoder()
                let reply = try decoder.decode(Reply.self, from: data)
                if body == nil { savings = try decoder.decode(Savings.self, from: data) }
                if let updated = reply.savings { savings = updated }
                if let count = reply.pagesSynced { pagesSynced = count }
                enabled = reply.enabled
                online = true
                seenOnline = true
                failure = nil
                succeeded = true
            } catch {
                guard !Task.isCancelled else { return }
                online = false
                pagesSynced = nil
                failure = error is DecodingError ? "Restart the daemon to update OneContext." : nil
                // Launched (e.g. at login) with no daemon running: bring it up once instead of waiting for a click.
                if !seenOnline, !(error is DecodingError) {
                    seenOnline = true
                    startDaemon()
                }
            }
        }
    }

    private func finishRefresh(_ ok: Bool) {
        refreshing = false
        refreshed = ok
        guard ok else { return }
        flash?.cancel()
        flash = Task {
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            guard !Task.isCancelled else { return }
            refreshed = false
            renderPill()
        }
    }

    /// Bring an open share card in line with a toggle or refresh made from the pill or menu.
    private func syncPopup() {
        guard popupVisible, let webView else { return }
        let js = "if (typeof OC !== 'undefined') OC.load();"
            + "if (typeof ShareCard !== 'undefined' && ShareCard.isOpen()) ShareCard.load().then(function (ok) { if (ok && ShareCard.isOpen()) ShareCard.play(); });"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    @objc private func startDaemon() {
        // The recorded node is a versioned Homebrew Cellar path that `brew upgrade node` deletes; fall back to the stable links.
        let fm = FileManager.default
        let nodes = [Self.setting("Node"), "/opt/homebrew/bin/node", "/usr/local/bin/node"].compactMap { $0 }
        guard !starting else { return }
        guard let node = nodes.first(where: { fm.isExecutableFile(atPath: $0) }),
              let cli = Self.setting("CLI"), fm.fileExists(atPath: cli) else { startFailed(); return }
        let child = Process()
        child.executableURL = URL(fileURLWithPath: node)
        child.arguments = [cli, "daemon", "start"]
        var env = ProcessInfo.processInfo.environment
        env["ONECONTEXT_HOME"] = home.path
        env["ONECONTEXT_PORT"] = String(port)
        let configured = Self.setting("Project") ?? NSHomeDirectory()
        let project = FileManager.default.fileExists(atPath: configured) ? configured : NSHomeDirectory()
        child.currentDirectoryURL = URL(fileURLWithPath: project, isDirectory: true)
        env["ONECONTEXT_PROJECT_DIR"] = project
        child.environment = env
        child.standardOutput = FileHandle.nullDevice
        child.standardError = FileHandle.nullDevice
        starting = true
        failure = nil
        render()
        child.terminationHandler = { [weak self] process in
            Task { @MainActor in
                self?.starting = false
                if process.terminationStatus == 0 { self?.poll() }
                else { self?.startFailed() }
            }
        }
        do { try child.run() } catch { startFailed() }
    }

    private func startFailed() {
        starting = false
        failure = "Could not start. Run onecontext menubar again."
        render()
    }

    // MARK: Share popup

    @objc private func share() { showPopup(share: true) }

    /// One click on the pill opens the compact Data view (Graph and Share one tab away) right inside the floating popup.
    @objc private func togglePopup() {
        if popupVisible { hidePopup() } else { showPopup(share: false) }
    }

    private func ensurePopup() -> (FloatingPanel, WKWebView) {
        if let popup, let webView { return (popup, webView) }
        let size = popupSize
        let panel = FloatingPanel.make(size: size, keyable: true, behavior: [.canJoinAllSpaces, .fullScreenAuxiliary], resizable: true)
        panel.minSize = Self.minPopupSize
        panel.onCancel = { [weak self] in self?.hidePopup() }
        panel.onPress = { [weak self] in self?.focusPopup() }
        let surface = LedgerSurface(frame: NSRect(origin: .zero, size: size))
        surface.autoresizesSubviews = true
        let config = WKWebViewConfiguration()
        config.userContentController.add(BridgeProxy(owner: self), name: "onecontext")
        config.websiteDataStore = .default()
        let web = WKWebView(frame: surface.bounds.insetBy(dx: 1, dy: 1), configuration: config)
        web.autoresizingMask = [.width, .height]
        web.setValue(false, forKey: "drawsBackground") // no white flash before the dark card paints
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setAccessibilityLabel("OneContext usage and memory")
        surface.addSubview(web)
        panel.contentView = surface
        popup = panel
        webView = web
        return (panel, web)
    }

    private func showPopup(share: Bool) {
        guard online else {
            if !starting { startDaemon() }
            return
        }
        rememberPopupSize()
        let (panel, web) = ensurePopup()
        popupShare = share
        let stamp = Int(Date().timeIntervalSince1970 * 1000)
        let path = share ? "/?share=1&hud=1&range=all" : "/?hud=1"
        guard let url = URL(string: "\(origin)\(path)&t=\(stamp)") else { return }
        web.setAccessibilityLabel(share ? "OneContext savings card" : "OneContext usage and memory")
        web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10))
        placePopup()
        panel.orderFrontRegardless()
        focusPopup()
        panel.makeFirstResponder(web)
        watchGestures()
    }

    private func focusPopup() {
        if !NSApp.isActive {
            previousApp = NSWorkspace.shared.frontmostApplication
            NSApp.activate(ignoringOtherApps: true)
        }
        popup?.makeKey()
    }

    /// While another app is active macOS can hand it the pinches and scrolls made over the popup. A global monitor
    /// sees only events that went elsewhere, so forwarding those to the graph never zooms twice.
    private func watchGestures() {
        guard gestureMonitor == nil else { return }
        gestureMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.magnify, .scrollWheel]) { [weak self] event in
            let pinch = event.type == .magnify
            let delta = pinch ? -event.magnification * 120 : -event.scrollingDeltaY * (event.hasPreciseScrollingDeltas ? 1 : 16)
            MainActor.assumeIsolated { self?.forwardZoom(delta: delta, pinch: pinch) }
        }
    }

    private func forwardZoom(delta: CGFloat, pinch: Bool) {
        let mouse = NSEvent.mouseLocation
        guard delta != 0, popupVisible, let popup, let webView, popup.frame.contains(mouse) else { return }
        let x = mouse.x - popup.frame.minX - 1, y = popup.frame.maxY - mouse.y - 1
        webView.evaluateJavaScript("hudZoom(\(x),\(y),\(delta),\(pinch))", completionHandler: nil)
    }

    private func hidePopup() {
        guard let popup else { return }
        rememberPopupSize()
        popup.orderOut(nil)
        if let gestureMonitor { NSEvent.removeMonitor(gestureMonitor) }
        gestureMonitor = nil
        if NSApp.isActive { previousApp?.activate() }
        previousApp = nil
        // Stop the reveal animation and timers while hidden; the next open reloads a fresh card.
        if let blank = URL(string: "about:blank") { webView?.load(URLRequest(url: blank)) }
    }

    /// Keeps a user's edge resize for the rest of the session (Reset HUD Position restores the default).
    private func rememberPopupSize() {
        guard let popup, popup.isVisible else { return }
        popupSize = NSSize(width: max(Self.minPopupSize.width, popup.frame.width.rounded()),
                           height: max(Self.minPopupSize.height, popup.frame.height.rounded()))
    }

    /// Right below the pill, flipped above it when there is no room, always inside the visible frame.
    private func placePopup() {
        guard let popup else { return }
        let anchor = pill?.frame ?? NSRect(origin: defaultPillOrigin(), size: Self.pillSize)
        let screen = NSScreen.screens.first(where: { $0.frame.intersects(anchor) }) ?? NSScreen.main ?? NSScreen.screens.first
        let visible = screen?.visibleFrame ?? anchor
        let gap: CGFloat = 8, margin: CGFloat = 8
        let width = min(popupSize.width, visible.width - margin * 2)
        let height = min(popupSize.height, visible.height - margin * 2)
        var x = anchor.maxX - width
        if x < visible.minX + margin { x = anchor.minX }
        var y = anchor.minY - gap - height
        if y < visible.minY + margin, anchor.maxY + gap + height <= visible.maxY - margin { y = anchor.maxY + gap }
        x = min(max(x, visible.minX + margin), visible.maxX - width - margin)
        y = min(max(y, visible.minY + margin), visible.maxY - height - margin)
        popup.setFrame(NSRect(x: x.rounded(), y: y.rounded(), width: width, height: height), display: true)
    }

    // MARK: JS bridge

    private func isLocal(_ url: URL) -> Bool {
        url.scheme == "http" && url.host == "127.0.0.1" && url.port == port
    }

    private static func allowedExternal(_ url: URL) -> Bool {
        if url.scheme == "https", let host = url.host, !host.isEmpty { return true }
        return url.scheme == "http" && url.host == "127.0.0.1"
    }

    private static func png(from value: Any?) -> Data? {
        let prefix = "data:image/png;base64,"
        guard let text = value as? String, text.hasPrefix(prefix), text.count < 40_000_000,
              let data = Data(base64Encoded: String(text.dropFirst(prefix.count)), options: .ignoreUnknownCharacters),
              data.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) else { return nil }
        return data
    }

    private static func safeFilename(_ value: Any?) -> String {
        let raw = (value as? String) ?? ""
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_."))
        var name = String(raw.unicodeScalars.map { allowed.contains($0) && $0.isASCII ? Character($0) : "-" })
        while name.hasPrefix(".") || name.hasPrefix("-") { name.removeFirst() }
        if name.lowercased().hasSuffix(".png") { name = String(name.dropLast(4)) }
        name = String(name.prefix(80))
        return (name.isEmpty ? "onecontext-card" : name) + ".png"
    }

    fileprivate func bridge(_ message: WKScriptMessage) {
        let source = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, source.protocol == "http", source.host == "127.0.0.1", source.port == port,
              let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "copyPng":
            guard let png = Self.png(from: body["dataUrl"]) else { return }
            copyToPasteboard(png)
        case "downloadPng":
            guard let png = Self.png(from: body["dataUrl"]) else { return }
            saveToDownloads(png, name: Self.safeFilename(body["filename"]))
        case "openExternal":
            guard let text = body["url"] as? String, let url = URL(string: text), Self.allowedExternal(url) else { return }
            NSWorkspace.shared.open(url)
            // Opening the full graph in the browser gets the popup out of the way; share links (X) keep it open.
            if isLocal(url) || body["minimize"] as? Bool == true { minimizeForGraph() }
        case "close":
            hidePopup()
        case "stateChanged":
            if let on = body["enabled"] as? Bool {
                enabled = on
                online = true
                render()
            }
            poll()
        default:
            break
        }
    }

    private func copyToPasteboard(_ png: Data) {
        let board = NSPasteboard.general
        board.clearContents()
        board.declareTypes([.png, .tiff], owner: nil)
        board.setData(png, forType: .png)
        if let tiff = NSImage(data: png)?.tiffRepresentation { board.setData(tiff, forType: .tiff) }
    }

    private func saveToDownloads(_ png: Data, name: String) {
        let manager = FileManager.default
        let folder = manager.urls(for: .downloadsDirectory, in: .userDomainMask).first
            ?? manager.homeDirectoryForCurrentUser.appendingPathComponent("Downloads", isDirectory: true)
        try? manager.createDirectory(at: folder, withIntermediateDirectories: true)
        let stem = String(name.dropLast(4))
        var target = folder.appendingPathComponent(name)
        var n = 1
        while manager.fileExists(atPath: target.path), n < 1000 {
            target = folder.appendingPathComponent("\(stem)-\(n).png")
            n += 1
        }
        do {
            try png.write(to: target, options: .atomic)
            NSWorkspace.shared.activateFileViewerSelecting([target])
        } catch {
            NSSound.beep()
        }
    }

    // MARK: WebKit delegates: external links open in the real browser, never inside the popup

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { return decisionHandler(.cancel) }
        if isLocal(url) || url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" {
            return decisionHandler(.allow)
        }
        if Self.allowedExternal(url) { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url, Self.allowedExternal(url) { NSWorkspace.shared.open(url) }
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if popupVisible { showPopup(share: popupShare) }
    }

    // MARK: Browser fallbacks

    private func open(_ path: String) {
        if let url = URL(string: origin + path) { NSWorkspace.shared.open(url) }
    }

    @objc private func graph() {
        minimizeForGraph()
        open("/")
    }
    @objc private func quit() { NSApp.terminate(nil) }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let bar = OneContextBar()
    app.setActivationPolicy(.accessory)
    app.delegate = bar
    withExtendedLifetime(bar) { app.run() }
}
