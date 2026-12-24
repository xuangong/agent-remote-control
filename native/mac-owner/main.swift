import AppKit
import LocalAuthentication

@MainActor
@discardableResult
func dialog(_ title: String, _ message: String, action: String? = nil) -> Bool {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = message
    alert.addButton(withTitle: action == nil ? "Close" : "Cancel")
    if let action { alert.addButton(withTitle: action) }
    return alert.runModal() == .alertSecondButtonReturn
}

@MainActor
func chooseInstallation() throws -> Installation? {
    let path = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".agent-remote-control/agent-host").path
    let target = try? Installation(path: path)
    let mode = NSAlert()
    mode.messageText = "ARC Owner Setup"
    mode.informativeText = """
        Account-managed Mac? Controller 0.3.66 and 0.3.67 cannot verify your ARC account here. Close this app. Pairing, signing in or using a shared Host cannot authorize account enrollment.

        For independent local setup only, choose the installation on this Mac.
        \(target?.path ?? "")
        """
    mode.addButton(withTitle: "Close")
    if target != nil { mode.addButton(withTitle: "Use local installation") }
    mode.addButton(withTitle: "Choose local folder…")
    let answer = mode.runModal()
    if answer == .alertFirstButtonReturn { return nil }
    if answer == .alertSecondButtonReturn, let target { return target }
    let panel = NSOpenPanel()
    panel.message = "Choose the existing Controller state folder containing installation-id."
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.canCreateDirectories = false
    guard panel.runModal() == .OK, let url = panel.url else { return nil }
    return try Installation(path: url.path)
}

@MainActor
func setup() async throws {
    guard Keychain.hasDedicatedGroup() else {
        dialog("Signed app required", "Use the approved build of ARC Owner Setup with its dedicated Keychain group.")
        return
    }
    guard let target = try chooseInstallation() else { return }
    let context = LAContext()
    defer { context.invalidate() }
    context.touchIDAuthenticationAllowableReuseDuration = 0
    let store = Keychain(installation: target.id, context: context)
    let exists = try target.existing() != nil
    let action = exists ? "Check local owner" : "Set up local owner"
    let details = exists
        ? "Compare the existing public key with this Mac’s Keychain. No key will be changed."
        : "Create or resume a device-only software key in Keychain and register its public key. This app cannot sign commands or move the key to another Mac. Use separate offline setup if you need a portable signer."
    guard dialog(action + "?", """
        Installation \(target.id)
        \(target.path)

        \(details)

        Local mode only. This does not bind an ARC account. Other software in this Mac account can change local files. For account-managed devices, cancel and wait for account enrollment support.
        """, action: action) else { return }
    let reason = "\(action) for installation \(target.id)"
    context.localizedReason = reason
    do {
        guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) else { return }
    } catch let error as LAError where [.userCancel, .systemCancel, .appCancel].contains(error.code) {
        return
    }
    let identity = try target.enroll(store: store) { current in
        guard exists == current else { throw SetupError.conflict }
        return true
    }
    guard let identity else { return }
    dialog("Local owner verified on disk", """
        Installation \(target.id)
        SHA-256
        \(identity.fingerprint)

        A new registration takes effect only after an approved Controller restart. Running status is unknown. This app cannot restart, sign commands or grant account access.
        """)
}

NSApplication.shared.setActivationPolicy(.regular)
Task { @MainActor in
    NSApp.activate(ignoringOtherApps: true)
    do {
        try await setup()
    } catch SetupError.unsafeInstallation {
        dialog("Check the installation", "Use the original private Controller folder with a valid installation-id. Links and shared writable folders are unsupported.")
    } catch SetupError.missingSigner {
        dialog("Local signer unavailable", "An owner is already registered. Use the original signer or arrange independent recovery. The public key was left in place.")
    } catch SetupError.conflict, SetupError.unsafeAnchor {
        dialog("Owner registration conflict", "The owner file is unsafe, changed or belongs to another signer. Stop and verify the installation independently. No replacement was attempted.")
    } catch {
        dialog("Setup incomplete", "Check Keychain access and the original installation. Reopen this app to resume with the saved key or verify the file. Do not delete existing keys.")
    }
    NSApp.terminate(nil)
}
NSApp.run()
