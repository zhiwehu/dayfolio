import AppKit
import Foundation

// Native menu-bar launcher. The journal remains the existing local web app.
@main
final class DayfolioLauncher: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var statusMenu: NSMenuItem!
    private var openMenu: NSMenuItem!
    private var service: Process?
    private var outputPipe: Pipe?
    private var outputBuffer = Data()
    private var localURL: URL?
    private var quitting = false
    private static let releasesURL = URL(string: "https://github.com/zhiwehu/dayfolio/releases")!
    // Only called in response to the menu action; no background version check.
    private var releaseOpener: (URL) -> Bool = { NSWorkspace.shared.open($0) }

    private func releaseMenuItem() -> NSMenuItem {
        let item = NSMenuItem(title: "查看正式版本…", action: #selector(DayfolioLauncher.openReleases), keyEquivalent: "")
        item.target = self
        return item
    }

    @objc private func openReleases() {
        if !releaseOpener(Self.releasesURL) {
            let alert = NSAlert()
            alert.messageText = "暂时无法打开浏览器"
            alert.informativeText = "请在浏览器打开 Dayfolio 的 GitHub Releases 页面查看正式版本。"
            alert.runModal()
        }
    }

    private static func menuCat() -> NSImage? {
        guard let resource = Bundle.main.resourceURL?.appendingPathComponent("DayfolioMenuCat.png"),
              let image = NSImage(contentsOf: resource) else { return nil }
        image.size = NSSize(width: 18, height: 18)
        // White face, dark outline and orange ear survive both menu appearances.
        // A template mask would discard the mascot's distinctive colors.
        image.isTemplate = false
        image.accessibilityDescription = "Dayfolio"
        return image
    }

    static func main() {
        if Array(CommandLine.arguments.dropFirst()) == ["--check-menu-icon"] {
            guard let image = menuCat(), image.size == NSSize(width: 18, height: 18),
                  !image.isTemplate,
                  image.representations.contains(where: { $0.pixelsWide == 36 && $0.pixelsHigh == 36 }) else {
                print("Dayfolio menu icon resource invalid")
                exit(1)
            }
            print("PASS: bundled full-color Dayfolio cat menu icon, 18pt / 36px")
            return
        }
        if Array(CommandLine.arguments.dropFirst()) == ["--check-release-menu"] {
            // Exercise the actual menu action with an injected local recorder,
            // never open a browser or contact GitHub during CI.
            let delegate = DayfolioLauncher()
            var opened: URL?
            delegate.releaseOpener = { url in opened = url; return true }
            let item = delegate.releaseMenuItem()
            guard opened == nil, item.target === delegate, item.title == "查看正式版本…",
                  let action = item.action, action == #selector(DayfolioLauncher.openReleases) else { exit(1) }
            _ = delegate.perform(action)
            guard opened?.absoluteString == "https://github.com/zhiwehu/dayfolio/releases" else { exit(1) }
            print("PASS: release menu opens only the official GitHub Releases page on click")
            return
        }
        let app = NSApplication.shared
        let delegate = DayfolioLauncher()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let image = Self.menuCat() {
            statusItem.button?.image = image
        } else if let image = NSApp.applicationIconImage.copy() as? NSImage {
            image.size = NSSize(width: 18, height: 18)
            image.isTemplate = false
            image.accessibilityDescription = "Dayfolio"
            statusItem.button?.image = image
        } else {
            statusItem.button?.title = "🐾"
        }
        statusItem.button?.toolTip = "Dayfolio · 打开手账或退出"
        let menu = NSMenu()
        menu.autoenablesItems = false
        statusMenu = NSMenuItem(title: "正在打开手账…", action: nil, keyEquivalent: "")
        statusMenu.isEnabled = false
        menu.addItem(statusMenu)
        openMenu = NSMenuItem(title: "打开手账", action: #selector(openJournal), keyEquivalent: "")
        openMenu.target = self
        openMenu.isEnabled = false
        menu.addItem(openMenu)
        menu.addItem(releaseMenuItem())
        menu.addItem(.separator())
        let quit = NSMenuItem(title: "退出 Dayfolio", action: #selector(quitJournal), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)
        statusItem.menu = menu

        // A compact menu item can still be hidden behind the MacBook notch.
        // Keep the normal Dock icon and app menu so Quit remains accessible.
        let mainMenu = NSMenu()
        let appItem = NSMenuItem(title: "Dayfolio", action: nil, keyEquivalent: "")
        let appMenu = NSMenu(title: "Dayfolio")
        let appOpen = NSMenuItem(title: "打开手账", action: #selector(openJournal), keyEquivalent: "o")
        appOpen.target = self
        appMenu.addItem(appOpen)
        appMenu.addItem(releaseMenuItem())
        appMenu.addItem(.separator())
        let appQuit = NSMenuItem(title: "退出 Dayfolio", action: #selector(quitJournal), keyEquivalent: "q")
        appQuit.target = self
        appMenu.addItem(appQuit)
        appItem.submenu = appMenu
        mainMenu.addItem(appItem)
        NSApp.mainMenu = mainMenu
        launch()
    }

    private func launch() {
        guard let resources = Bundle.main.resourceURL else { fail(); return }
        let node = resources.appendingPathComponent("bin/node")
        let script = resources.appendingPathComponent("app/scripts/desktop-local.mjs")
        let helper = resources.appendingPathComponent("bin/dayfolio-connect")
        let process = Process()
        process.executableURL = node
        process.arguments = [script.path]
        var environment = ProcessInfo.processInfo.environment
        // Never accidentally point the desktop app at an existing Docker/production store.
        environment.removeValue(forKey: "DAYFOLIO_DESKTOP_HOME")
        environment["DAYFOLIO_DESKTOP_HELPER"] = helper.path
        environment["NODE_ENV"] = "production"
        process.environment = environment
        let pipe = Pipe()
        outputPipe = pipe
        process.standardOutput = pipe
        process.standardError = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            DispatchQueue.main.async { self?.consume(data) }
        }
        process.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                guard let self = self, !self.quitting else { return }
                self.localURL = nil
                self.openMenu.isEnabled = false
                self.fail()
            }
        }
        do {
            try process.run()
            service = process
        } catch {
            fail()
        }
    }

    private func consume(_ data: Data) {
        outputBuffer.append(data)
        while let end = outputBuffer.firstIndex(of: 10) {
            let line = String(decoding: outputBuffer.prefix(upTo: end), as: UTF8.self)
            outputBuffer.removeSubrange(...end)
            guard line.hasPrefix("DAYFOLIO_READY ") else { continue }
            guard let url = URL(string: String(line.dropFirst("DAYFOLIO_READY ".count))),
                  url.scheme == "http", url.host == "127.0.0.1",
                  let port = url.port, (1024...65535).contains(port),
                  url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
                  url.path == "" || url.path == "/" else { continue }
            localURL = url
            statusMenu.title = "手账正在运行"
            openMenu.isEnabled = true
            openJournal()
        }
        if outputBuffer.count > 8192 { outputBuffer.removeAll() }
    }

    private func fail() {
        statusMenu.title = "手账未能打开"
        let alert = NSAlert()
        alert.messageText = "Dayfolio 暂时无法打开"
        alert.informativeText = "请先退出 Dayfolio，再重新打开。已保存的手账不会因此被删除。"
        alert.addButton(withTitle: "知道了")
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }

    @objc private func openJournal() {
        if let url = localURL { NSWorkspace.shared.open(url) }
    }

    @objc private func quitJournal() {
        NSApp.terminate(nil)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openJournal()
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        quitting = true
        outputPipe?.fileHandleForReading.readabilityHandler = nil
        if let service = service, service.isRunning { service.terminate() }
    }
}
