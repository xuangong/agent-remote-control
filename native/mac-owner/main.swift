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
func registerBeforeRecovery(_ controller: LocalController, context: LAContext, store: Keychain) async throws {
    guard try controller.target.existing() == nil else {
        dialog("Existing owner file preserved", """
            Do not replace the key or retry an unresolved update. Keep this Controller running while the independent operator reviews the original installation, connection and update records.
            """)
        return
    }
    let panel = NSOpenPanel()
    panel.message = "Setup 1.3 supports 0.3.66 only for registration before recovery of a pending 0.3.67 update. Choose the independent operator’s folder containing observer.sock. Otherwise cancel and ask the operator to review the installation. Do not restart or retry."
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.canCreateDirectories = false
    guard panel.runModal() == .OK, let folder = panel.url else { return }
    let alert = NSAlert()
    alert.messageText = "Verify the independent capture"
    alert.informativeText = "Enter the 64-digit SHA-256 from your independent operator’s approved record. Never use a digest supplied by the target Controller or an ARC session."
    let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 480, height: 24))
    alert.accessoryView = input
    alert.addButton(withTitle: "Cancel")
    alert.addButton(withTitle: "Check records")
    guard alert.runModal() == .alertSecondButtonReturn else { return }
    let review = LegacyReview(directory: folder.path, pin: input.stringValue)
    let saved = try review.check(controller)
    guard dialog("Register a key only?", """
        Host \(saved.host)
        Installation \(controller.target.id)
        \(controller.target.path)
        Pending 0.3.67 operation \(saved.operation)
        Old connection \(saved.connection)
        Boot \(saved.boot)

        Compare these details with the independent record. This creates or resumes a device-only Keychain signer under your current login. Other software under this login can change files. Only the public key will be registered. No restart or update is authorized.
        """, action: "Register public key"), NSApp.isActive else { return }
    context.localizedReason = "Register a local owner for installation " + controller.target.id
    guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: context.localizedReason) else { return }
    guard let key = try review.register(controller, reviewed: saved, store: store, authorized: { NSApp.isActive }) else { return }
    dialog("Public key saved. Recovery still required.", """
        Owner SHA-256 \(key.fingerprint)
        Retention receipt \(saved.receipt)

        Record the fingerprint independently. The running Controller has not loaded this key. Keep the original installation and pending operation. Do not restart, install or retry. Recovery requires independent outage approval, verified isolation and cold boot, fresh witnesses and an authorized recovery operation.
        """)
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
    if current.requiresIndependentReview {
        try await registerBeforeRecovery(initial, context: context, store: store)
        return
    }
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
    } catch ReviewError.unavailable {
        dialog("Independent evidence required", "Stop here. Ask the independent operator to verify the archived records, retention signature, active lease, original connection and running installation. Keep any saved key. Do not restart or retry the update.")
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
