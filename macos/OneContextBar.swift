import Cocoa

private struct DaemonInfo: Decodable {
    let port: Int
}

private struct Savings: Decodable {
    let net: Int
    let percentSaved: Double

    var compact: String {
        let n = Double(net)
        guard abs(n) >= 1_000 else { return String(net) }
        let unit = abs(n) >= 1_000_000 ? 1_000_000.0 : 1_000.0
        let rounded = (n / unit * 10).rounded() / 10
        let value = abs(rounded) < 10 && rounded != rounded.rounded()
            ? String(rounded) : String(Int(rounded.rounded()))
        return value + (unit == 1_000 ? "k" : "M")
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

@MainActor
private final class OneContextBar: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let menu = NSMenu()
    private let summary = NSMenuItem()
    private let detail = NSMenuItem()
    private let switchItem = NSMenuItem()
    private let refreshItem = NSMenuItem()
    private let startItem = NSMenuItem()
    private let shareItem = NSMenuItem()
    private let graphItem = NSMenuItem()
    private let session = URLSession(configuration: .ephemeral, delegate: LocalOnly(), delegateQueue: nil)
    private var timer: Timer?
    private var request: Task<Void, Never>?
    private var starting = false
    private var changing = false
    private var online = false
    private var enabled = true
    private var savings = Savings(net: 0, percentSaved: 0)
    private var pagesSynced: Int?
    private var failure: String?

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

    func applicationDidFinishLaunching(_ notification: Notification) {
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
        add(shareItem, "Share Savings Card on X...", #selector(share))
        add(graphItem, "Open Knowledge Graph", #selector(graph), key: "g")
        menu.addItem(.separator())
        add(NSMenuItem(), "Quit OneContext Bar", #selector(quit), key: "q")
        render()
        poll()
        let timer = Timer(timeInterval: 15, target: self, selector: #selector(poll), userInfo: nil, repeats: true)
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    func menuWillOpen(_ menu: NSMenu) { poll() }

    private func add(_ row: NSMenuItem, _ title: String, _ action: Selector, key: String = "") {
        row.title = title
        row.target = self
        row.action = action
        row.keyEquivalent = key
        menu.addItem(row)
    }

    // Keep the same menu items under the pointer while asynchronous polls finish.
    private func render() {
        let state = enabled ? "Active" : "Paused"
        let percent = savings.percentSaved.rounded()
        let reduction = String(format: "%.0f%% ", abs(percent)) + (percent < 0 ? "more" : "less")
        let title = online ? (enabled ? "\(savings.compact) saved" : "OFF") : "offline"
        item.button?.title = "1C · \(title)"
        summary.title = online ? "\(savings.compact) tokens saved · \(reduction) · \(state)"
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
        graphItem.isEnabled = online
        shareItem.isEnabled = online
    }

    @objc private func poll() {
        guard request == nil, !starting else { return }
        fetch("/api/savings?range=all")
    }

    @objc private func toggle() { fetch("/api/toggle", body: ["enabled": !enabled]) }
    @objc private func refresh() { fetch("/api/refresh", body: [:]) }

    private func fetch(_ path: String, body: [String: Bool]? = nil) {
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
            render()
        }
        request = Task {
            defer {
                if !Task.isCancelled {
                    changing = false
                    request = nil
                    render()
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
                failure = nil
            } catch {
                guard !Task.isCancelled else { return }
                online = false
                pagesSynced = nil
                failure = error is DecodingError ? "Restart the daemon to update OneContext." : nil
            }
        }
    }

    @objc private func startDaemon() {
        guard !starting, let node = Self.setting("Node"), let cli = Self.setting("CLI") else { return }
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

    private func open(_ path: String) {
        if let url = URL(string: origin + path) { NSWorkspace.shared.open(url) }
    }

    @objc private func share() { open("/?share=1") }
    @objc private func graph() { open("/") }
    @objc private func quit() { NSApp.terminate(nil) }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let bar = OneContextBar()
    app.setActivationPolicy(.accessory)
    app.delegate = bar
    withExtendedLifetime(bar) { app.run() }
}
