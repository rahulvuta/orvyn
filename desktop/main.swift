import Cocoa
import WebKit

@MainActor
final class Desktop: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandlerWithReply, NSMenuItemValidation {
    var window: NSWindow!
    var web: WKWebView!
    let server = Process()
    let output = Pipe()
    let errors = Pipe()
    let lifeline = Pipe() // the service stops when this closes, also if the app crashes
    var port = 4317
    var closing = false
    var ready = false
    var buffer = Data()

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let app = NSMenu()
        menu.addItem(withTitle: "Orvyn", action: nil, keyEquivalent: "").submenu = app
        app.addItem(withTitle: "About Orvyn", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Orvyn", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit Orvyn", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = NSMenu(title: "File")
        menu.addItem(withTitle: "File", action: nil, keyEquivalent: "").submenu = file
        file.addItem(withTitle: "Open Folder…", action: #selector(openFolder(_:)), keyEquivalent: "o").target = self
        let edit = NSMenu(title: "Edit")
        menu.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
        for (name, key) in [("Undo","z"), ("Redo","Z"), ("Cut","x"), ("Copy","c"), ("Paste","v"), ("Select All","a")] {
            edit.addItem(withTitle: name, action: Selector(name.lowercased().replacingOccurrences(of: " all", with: "All") + ":"), keyEquivalent: key)
        }
        let windows = NSMenu(title: "Window")
        menu.addItem(withTitle: "Window", action: nil, keyEquivalent: "").submenu = windows
        windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = windows
        NSApp.mainMenu = menu
        NSApp.appearance = NSAppearance(named: .darkAqua)
        let config = WKWebViewConfiguration()
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "chooseRepository")
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        let frame = NSScreen.main!.visibleFrame.insetBy(dx: 30, dy: 35)
        window = NSWindow(contentRect: NSRect(x: 0,y: 0,width: min(1586,frame.width),height: min(992,frame.height)),
                          styleMask: [.titled,.closable,.miniaturizable,.resizable], backing: .buffered, defer: false)
        window.title = "Orvyn"
        window.minSize = NSSize(width: 900, height: 600)
        window.isReleasedWhenClosed = false
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("Workspace")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        start()
    }

    func start() {
        let root = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
        var env = ProcessInfo.processInfo.environment
        port = Int(env["ORVYN_PORT"] ?? "") ?? 4317
        env["ORVYN_NO_OPEN"] = "1"
        env["PATH"] = [env["PATH"] ?? "", "/opt/homebrew/bin", "/usr/local/bin", NSHomeDirectory()+"/.local/bin"].joined(separator: ":")
        server.environment = env
        server.currentDirectoryURL = root
        server.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        server.arguments = ["node", "src/server/main.ts", "--stop-with-stdin"]
        server.standardInput = lifeline
        server.standardOutput = output
        server.standardError = errors
        errors.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            DispatchQueue.main.async { self.buffer = (self.buffer + data).suffix(4096) }
        }
        output.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            DispatchQueue.main.async { self.receive(data) }
        }
        server.terminationHandler = { _ in
            DispatchQueue.main.async {
                if self.closing { NSApp.reply(toApplicationShouldTerminate: true) }
                else { self.fail(String(decoding: self.buffer, as: UTF8.self)) }
            }
        }
        do { try server.run() } catch { fail(error.localizedDescription) }
    }

    var startup = Data()
    func receive(_ data: Data) {
        guard !ready else { return }
        startup.append(data)
        guard startup.last == 10, let line = String(decoding: startup, as: UTF8.self).split(separator: "\n").last,
              line.hasPrefix("http://127.0.0.1:\(port)/?key="), let url = URL(string: String(line)) else { return }
        ready = true
        startup.removeAll()
        web.load(URLRequest(url: url))
    }

    func fail(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "Orvyn’s local service stopped"
        alert.informativeText = message.isEmpty ? "Check your Node installation and reopen Orvyn." : message
        alert.runModal()
        NSApp.terminate(nil)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if url.scheme == "http", url.host == "127.0.0.1", url.port == port, action.targetFrame?.isMainFrame == true {
            // A link that says it is a download, such as a report, is saved and not shown in the window.
            decisionHandler(action.shouldPerformDownload ? .download : .allow)
        } else {
            decisionHandler(.cancel)
            if action.navigationType == .linkActivated && ["https","http"].contains(url.scheme) {
                NSWorkspace.shared.open(url)
            }
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) {
        let picker = NSSavePanel()
        picker.nameFieldStringValue = suggestedFilename
        picker.beginSheetModal(for: window) { result in
            // A download does not replace a file, so the one you chose to replace goes first.
            if result == .OK, let url = picker.url { try? FileManager.default.removeItem(at: url) }
            completionHandler(result == .OK ? picker.url : nil)
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.host == "127.0.0.1", origin.port == port else {
            replyHandler(nil, "Invalid origin"); return
        }
        chooseFolder { replyHandler($0, nil) }
    }

    func chooseFolder(then done: @escaping @MainActor (String?) -> Void) {
        let picker = NSOpenPanel()
        picker.canChooseDirectories = true
        picker.canChooseFiles = false
        picker.prompt = "Choose repository"
        picker.beginSheetModal(for: window) { result in done(result == .OK ? picker.url?.path : nil) }
    }

    @objc func openFolder(_ sender: Any?) {
        chooseFolder { path in
            guard let path else { return }
            self.web.callAsyncJavaScript("dispatchEvent(new CustomEvent('orvyn:open-folder', { detail: path }))",
                                         arguments: ["path": path], in: nil, in: .page)
        }
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        item.action != #selector(openFolder(_:)) || (ready && window.attachedSheet == nil)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "Continue")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard server.isRunning else { return .terminateNow }
        closing = true
        server.terminate()
        return .terminateLater
    }
}

@main
struct Orvyn {
    @MainActor static func main() {
        let app = NSApplication.shared
        let desktop = Desktop()
        app.delegate = desktop
        app.setActivationPolicy(.regular)
        withExtendedLifetime(desktop) { app.run() }
    }
}
