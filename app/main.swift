// The Mac app: starts the hub, shows its page in a window, and stops the hub when you quit.
import AppKit
import WebKit

let port = 4777
let home = URL(string: "http://localhost:\(port)")!

final class App: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
  let hub = Process()
  let hold = Pipe() // the hub stops when this closes, even if the app crashes
  var window: NSWindow!
  var web: WKWebView!

  func applicationDidFinishLaunching(_ notification: Notification) {
    let config = WKWebViewConfiguration()
    config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "pickFolder")
    web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.underPageBackgroundColor = .clear

    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1080, height: 800),
                      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
    window.title = "Agent Hub"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.backgroundColor = NSColor(name: nil) { look in
      look.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        ? NSColor(srgbRed: 0x15 / 255, green: 0x20 / 255, blue: 0x2A / 255, alpha: 1)
        : NSColor(srgbRed: 0xF2 / 255, green: 0xF6 / 255, blue: 0xF8 / 255, alpha: 1)
    }
    window.minSize = NSSize(width: 420, height: 560)
    window.contentView = web
    window.isReleasedWhenClosed = false
    window.center()
    window.setFrameAutosaveName("Main")
    window.makeKeyAndOrderFront(nil)
    NSApp.activate()
    startHub()
  }

  func startHub() {
    let resources = Bundle.main.resourceURL!
    hub.executableURL = resources.appending(path: "node")
    hub.arguments = [resources.appending(path: "hub/hub.mjs").path]
    hub.environment = ProcessInfo.processInfo.environment.merging(["HUB_APP": "1", "PORT": "\(port)"]) { $1 }
    hub.standardInput = hold
    let output = Pipe()
    hub.standardOutput = output
    // The hub prints one line once it is ready.
    output.fileHandleForReading.readabilityHandler = { handle in
      let ready = !handle.availableData.isEmpty
      handle.readabilityHandler = nil
      DispatchQueue.main.async {
        if ready { self.web.load(URLRequest(url: home)) } else { self.fail() }
      }
    }
    do { try hub.run() } catch { fail() }
  }

  func fail() {
    let alert = NSAlert()
    alert.messageText = "Agent Hub could not start"
    alert.informativeText = "Another copy may already be running, for example in Terminal. Close it and open Agent Hub again."
    alert.runModal()
    NSApp.terminate(nil)
  }

  // Closing the window keeps the agents working; the Dock icon brings it back.
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    window.makeKeyAndOrderFront(nil)
    return true
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard hub.isRunning else { return .terminateNow }
    hub.terminationHandler = { _ in DispatchQueue.main.async { sender.reply(toApplicationShouldTerminate: true) } }
    hub.terminate()
    return .terminateLater
  }

  // Only the hub's own page opens in the window. Links go to the browser.
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
    guard let url = action.request.url else { return .cancel }
    if url.host() == home.host(), url.port == home.port, action.targetFrame != nil { return .allow }
    if ["http", "https", "mailto"].contains(url.scheme) { NSWorkspace.shared.open(url) }
    return .cancel
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.message = "Choose a folder the agents can read."
    panel.prompt = "Share"
    let answer = await panel.beginSheetModal(for: window)
    return (answer == .OK ? panel.url?.path : nil, nil)
  }
}

func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
  let holder = NSMenuItem()
  holder.submenu = NSMenu(title: title)
  items.forEach { holder.submenu!.addItem($0) }
  return holder
}
func item(_ title: String, _ action: Selector, _ key: String = "", _ mask: NSEvent.ModifierFlags = .command) -> NSMenuItem {
  let entry = NSMenuItem(title: title, action: action, keyEquivalent: key)
  entry.keyEquivalentModifierMask = mask
  return entry
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
let bar = NSMenu()
bar.items = [
  menu("Agent Hub", [
    item("About Agent Hub", #selector(NSApplication.orderFrontStandardAboutPanel(_:))), .separator(),
    item("Hide Agent Hub", #selector(NSApplication.hide(_:)), "h"),
    item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]), .separator(),
    item("Quit Agent Hub", #selector(NSApplication.terminate(_:)), "q"),
  ]),
  menu("Edit", [
    item("Undo", Selector(("undo:")), "z"), item("Redo", Selector(("redo:")), "z", [.command, .shift]), .separator(),
    item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"),
    item("Paste", #selector(NSText.paste(_:)), "v"), item("Select All", #selector(NSText.selectAll(_:)), "a"),
  ]),
  menu("Window", [
    item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"), item("Close", #selector(NSWindow.performClose(_:)), "w"),
    item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
  ]),
]
app.mainMenu = bar
app.run()
