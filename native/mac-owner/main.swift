import AppKit
import LocalAuthentication

@MainActor
@discardableResult
func dialog(_ title: String, _ message: String, action: String? = nil) -> Bool {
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
        Select the existing Controller on this Mac. Check the folder and installation ID before continuing. For Controller 0.3.66 or 0.3.67, local setup comes before browser trust.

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
    let original = try target.existing()
    let exists = original != nil
    let initial = try LocalController(target)
    let current = try initial.info()
    guard current.identity.remoteUpdate, !current.busy else { throw LocalError.unavailable }
    let action = exists ? "Check local owner" : "Set up local owner"
    let details = exists
        ? "Compare the existing public key with this Mac’s Keychain. No key will be changed."
        : "Create or resume a device-only Keychain signer. Only its public key will be registered. You cannot move the signer to another Mac. Cancel if you have an independent signer."
    guard dialog(action + "?", """
        Installation \(target.id)
        \(target.path)

        \(details)

        Running Controller \(current.identity.version). Other software under this Mac login can change local files. Browser trust requires separate approval after upgrading.
        """, action: action) else { return }
    guard NSApp.isActive, try target.existing() == original else { throw SetupError.conflict }
    let reason = "\(action) for installation \(target.id)"
    context.localizedReason = reason
    do {
        guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) else { return }
    } catch let error as LAError where [.userCancel, .systemCancel, .appCancel].contains(error.code) {
        return
    }
    guard NSApp.isActive, try target.existing() == original,
          try LocalController(target).record == initial.record else { throw SetupError.conflict }
    let identity = try target.enroll(store: store) { current in
        guard exists == current else { throw SetupError.conflict }
        return true
    }
    guard let identity else { return }
    guard try target.existing() == identity.line else { throw SetupError.conflict }
    var controller = initial
    if try !controller.info().ownerKeyReady {
        guard (try? LaunchAgent.loaded(controller.record, target)) == true else {
            dialog("Public key saved, restart required", """
                Installation \(target.id)
                \(target.path)
                SHA-256 \(identity.fingerprint)

                A managed restart could not be verified. Have the owner restart this Controller through its original service, then reopen Setup. Keep the original files and recovery access.
                """)
            return
        }
        guard dialog("Restart Controller \(current.identity.version)?", """
            Installation \(target.id)
            \(target.path)
            Public key SHA-256 \(identity.fingerprint)

            Save your work first. This stops only this Controller so its login service can start it with the registered key. Active work may be interrupted. Continue only with a recovery route to this Mac.
            """, action: "Restart Controller"), NSApp.isActive else { return }
        try controller.requestRestart(identity: identity, supervised: LaunchAgent.loaded)
        let previous = controller.record.pid
        let deadline = ContinuousClock.now + .seconds(50)
        while ContinuousClock.now < deadline {
            try await Task.sleep(for: .seconds(1))
            if let next = try? LocalController(target), next.record.pid != previous,
               let state = try? next.info(), state.ownerKeyReady, state.identity == current.identity {
                controller = next
                break
            }
        }
        guard controller.record.pid != previous else { throw LocalError.restartUnconfirmed }
    }
    let before = try controller.info()
    guard before.identity == current.identity, !before.busy else { throw LocalError.unavailable }
    let host = try controller.verifyStatus(identity: identity) { challenge in
        guard dialog("Verify local ownership?", """
            Installation \(target.id)
            \(target.path)
            Controller \(before.identity.version)
            SHA-256 \(identity.fingerprint)

            Sign one read-only team-status request to check the running Controller. No update or permission change is authorized.
            Challenge \(challenge.nonce)
            """, action: "Sign status check"), NSApp.isActive else { return nil }
        guard try target.existing() == identity.line, try LocalController(target).record == controller.record else { throw SetupError.conflict }
        return try store.signStatus(challenge)
    }
    guard let host else { return }
    context.invalidate()
    try readBack(target, host, identity, before)
}

@MainActor
func readBack(_ target: Installation, _ host: String, _ identity: Identity, _ before: ControllerInfo) throws {
    let reference = "Host " + host + "\nInstallation " + target.id + "\n" + target.path
    var summary = "Local signature accepted. Running Controller " + before.identity.version + "."
    while dialog("Check the first update", """
        \(reference)
        \(summary)

        In your signed-in ARC website, open Settings → Computers → this Host → Maintenance → Controller updates. Review the official target version and approve it there once. After reconnecting, check the running version here. If already updated, continue to Security → Trusted devices.
        """, action: "Check running version") {
        guard try target.existing() == identity.line else { throw SetupError.conflict }
        guard let next = try? LocalController(target), let info = try? next.info() else {
            summary = "Controller unavailable. Wait for reconnect or restore the original service. Do not repeat the update."
            continue
        }
        guard info.ownerKeyReady else { throw LocalError.unavailable }
        if info.confirmed(after: before) {
            dialog("Newer Controller running", """
                \(reference)
                Running \(info.identity.version)
                Revision \(info.identity.revision)

                Compare this version with the one you approved. Once the Controller supports browser trust, choose Allow compatible official updates in Settings → Account and about → Security → Trusted devices and match the code on this Mac.
                """)
            return
        }
        summary = "Running " + info.identity.version + ". " + (info.status.phase == "failed" ?
            "Update failed. Check recovery and the previous version before retrying." :
            "No newer completed update verified here. Check the original update before trying again.")
    }
}

NSApplication.shared.setActivationPolicy(.regular)
Task { @MainActor in
    NSApp.activate(ignoringOtherApps: true)
    do {
        try await setup()
    } catch LocalError.restartUnconfirmed {
        dialog("Restart not confirmed", "Check the original service on this Mac and reopen Setup after it reconnects. Do not repeat the restart or remove the key.")
    } catch is LocalError {
        dialog("Controller not verified", "Check the original Controller, its launcher and update progress. Restore the approved installation and reopen Setup. No update was requested by this app.")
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
