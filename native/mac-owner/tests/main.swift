// Native filesystem and CryptoKit, in-memory storage and simulated consent only.
import CryptoKit
import Foundation

final class MemoryStore: OwnerStore {
    var key: Curve25519.Signing.PrivateKey?
    var interrupt = false
    var onCreate: () throws -> Void = {}
    var reads = 0
    func read() throws -> Identity? {
        reads += 1
        return key.map(Identity.init)
    }
    func create() throws {
        precondition(key == nil)
        key = Curve25519.Signing.PrivateKey()
        try onCreate()
        if interrupt { throw SetupError.interrupted }
    }
}

func rejects(_ body: () throws -> Void) {
    do { try body(); fatalError("unexpected success") } catch {}
}

let path = CommandLine.arguments[1]
let anchor = path + "/owner-public-key.spki"
let idFile = path + "/installation-id"
let id = UUID().uuidString.lowercased()
try (id + "\n").write(toFile: idFile, atomically: true, encoding: .ascii)
let installation = try Installation(path: path)
let store = MemoryStore()
func enroll(_ approve: Bool = true) throws -> Identity? {
    try installation.enroll(store: store) { _ in approve }
}
let cancelled = try enroll(false)
precondition(cancelled == nil && store.reads == 0 && store.key == nil)
store.interrupt = true
rejects { _ = try enroll() }
let original = Identity(store.key!)
precondition(!FileManager.default.fileExists(atPath: anchor))
store.interrupt = false
let resumed = try enroll()
precondition(resumed?.line == original.line)
let repeated = try enroll()
precondition(repeated?.line == original.line)
let second = MemoryStore()
rejects { _ = try installation.enroll(store: second) { _ in true } }
precondition(second.key == nil)
second.key = Curve25519.Signing.PrivateKey()
rejects { _ = try installation.enroll(store: second) { _ in true } }
let contents = try String(contentsOfFile: anchor, encoding: .ascii)
precondition(contents == original.line + "\n")
try FileManager.default.removeItem(atPath: anchor)
try FileManager.default.createSymbolicLink(atPath: anchor, withDestinationPath: path + "/missing")
rejects { _ = try enroll() }
try FileManager.default.removeItem(atPath: anchor)
let racing = MemoryStore()
racing.onCreate = { try "conflict".write(toFile: anchor, atomically: true, encoding: .ascii) }
rejects { _ = try installation.enroll(store: racing) { _ in true } }
let untouched = try String(contentsOfFile: anchor, encoding: .ascii)
precondition(untouched == "conflict")
try FileManager.default.removeItem(atPath: anchor)
let first = MemoryStore()
let result = try installation.enroll(store: first) { existing in !existing }
precondition(result != nil)
try FileManager.default.setAttributes([.posixPermissions: 0o620], ofItemAtPath: anchor)
rejects { _ = try installation.enroll(store: first) { _ in true } }
try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: anchor)
rejects {
    _ = try installation.enroll(store: first) { _ in
        try UUID().uuidString.write(toFile: idFile, atomically: true, encoding: .ascii)
        return true
    }
}
print(result!.fingerprint)

// The only local signature is a status read for the exact installation and UUID challenge.
let nonce = UUID().uuidString.lowercased()
let challenge = try StatusChallenge(installation: id, nonce: nonce, identity: original)
let signature = try challenge.sign(using: store.key!)
let signed = Data(base64Encoded: signature)!
func accepts(_ name: String, _ installation: String, _ token: String) -> Bool {
    let line = #"["arc-local-host-v1","\#(installation)","\#(token)",{"command":"\#(name)"}]"#
    return store.key!.publicKey.isValidSignature(signed, for: Data(line.utf8))
}
precondition(accepts("team-status", id, nonce))
precondition(!accepts("controller-update", id, nonce))
precondition(!accepts("team-status", UUID().uuidString, nonce))
precondition(!accepts("team-status", id, UUID().uuidString))
rejects { _ = try challenge.sign(using: second.key!) }
rejects { _ = try StatusChallenge(installation: id, nonce: nonce + "\n", identity: original) }
rejects { _ = try StatusChallenge(installation: "other", nonce: nonce, identity: original) }
let label = "org.agent-remote-control." + installation.scope
func job(_ state: String, _ keepAlive: Bool) throws -> Bool {
    let data = try PropertyListSerialization.data(fromPropertyList: [
        "Label": label, "ProgramArguments": ["/test/node", "/test/launcher.js", "_serve"], "KeepAlive": keepAlive,
        "EnvironmentVariables": ["AGENT_HOST_STATE_DIR": state, "AGENT_HOST_LAUNCHD": "1"]
    ], format: .xml, options: 0)
    return try LaunchAgent.matches(plist: data, installation: installation, label: label)
}
let expectedJob = try job(path, true)
let wrongJob = try job(path + "-other", true)
let unmanaged = try job(path, false)
precondition(expectedJob && !wrongJob && !unmanaged)
func info(_ version: String, _ phase: String, _ operation: String, reported: String? = nil) -> ControllerInfo {
    ControllerInfo(identity: .init(version: version, revision: String(repeating: "b", count: 40), remoteUpdate: true),
                   ownerKeyReady: true, status: .init(phase: phase, version: reported ?? version, operationId: operation))
}
let previous = info("0.3.67", "succeeded", "previous")
precondition(info("0.3.100", "succeeded", "next").confirmed(after: previous))
precondition(!info("0.3.68", "waiting", "next").confirmed(after: previous))
precondition(!info("0.3.68", "succeeded", "previous").confirmed(after: previous))
precondition(!info("0.3.68", "succeeded", "next", reported: "0.3.69").confirmed(after: previous))
precondition(!info("0.3.67", "failed", "next").confirmed(after: previous))
