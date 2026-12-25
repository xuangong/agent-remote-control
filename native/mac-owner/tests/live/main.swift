// A disposable interactive test with an in-memory key. No AppKit or Keychain linkage.
import CryptoKit
import Foundation

final class TestStore: OwnerStore {
    let key = Curve25519.Signing.PrivateKey()
    func read() throws -> Identity? { Identity(key) }
    func create() throws { fatalError("unexpected key creation") }
}

func signal(_ text: String) {
    print(text)
    fflush(stdout)
}

let root = CommandLine.arguments[1]
guard root == ProcessInfo.processInfo.environment["HOME"], root.hasPrefix("/private/tmp/arc-owner-test-"),
      FileManager.default.fileExists(atPath: root + "/test-only") else { fatalError("Expected a disposable installation") }
let target = try Installation(path: root)
let store = TestStore()
let first = try LocalController(target)
let installed = try first.info()
precondition(!installed.ownerKeyReady)
precondition(installed.requiresIndependentReview == (installed.identity.version == "0.3.66"))
let owner = try target.enroll(store: store) { !$0 }!
let pinned = try first.info()
precondition(!pinned.ownerKeyReady)
signal("registered " + owner.fingerprint)
precondition(readLine() == "restart")
do {
    try first.requestRestart(identity: owner, supervised: { _, _ in false })
    fatalError("Unsupervised restart")
} catch LocalError.unavailable {}
try first.requestRestart(identity: owner, supervised: { record, target in
    record.supervisor == "launchd" && target.path == root && record.pid == first.record.pid
})
signal("stopped")
precondition(readLine() == "ready")
let next = try LocalController(target)
let before = try next.info()
precondition(next.record.pid != first.record.pid && before.ownerKeyReady && before.identity == installed.identity)
let cancelled = try next.verifyStatus(identity: owner) { _ in nil }
precondition(cancelled == nil)
let host = try next.verifyStatus(identity: owner) { try $0.sign(using: store.key) }
precondition(host == "fixture-host")
signal("verified " + before.identity.version)
precondition(readLine() == "readback")
let final = try LocalController(target).info()
precondition(final.identity.version == "0.3.67")
precondition(final.confirmed(after: before) == (before.identity.version == "0.3.66"))
signal("readback " + final.identity.version)
