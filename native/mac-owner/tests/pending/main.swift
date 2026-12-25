// The test binary has neither the Keychain adapter nor the app entry point.
import CryptoKit
import Foundation

final class TemporaryStore: OwnerStore {
    var key: Curve25519.Signing.PrivateKey?
    var reads = 0
    func read() throws -> Identity? {
        reads += 1
        return key.map(Identity.init)
    }
    func create() throws {
        precondition(key == nil)
        key = Curve25519.Signing.PrivateKey()
    }
}

let home = CommandLine.arguments[1]
guard home == ProcessInfo.processInfo.environment["HOME"], home.hasPrefix("/private/tmp/arc-legacy-owner-"),
      FileManager.default.fileExists(atPath: home + "/test-only") else { exit(2) }
let target = try Installation(path: home + "/state")
let controller = try LocalController(target)
let current = try controller.info()
precondition(current.requiresIndependentReview)
let review = LegacyReview(directory: home + "/observer", pin: CommandLine.arguments[2])
let mode = CommandLine.arguments[3]
let store = TemporaryStore()
do {
    let evidence = try review.check(controller)
    let identity = try review.register(controller, reviewed: evidence, store: store, authorized: { mode != "cancel" })
    if mode == "cancel" {
        precondition(identity == nil && store.reads == 0)
        print("cancelled")
    } else {
        guard mode == "accept", let identity else { exit(3) }
        let live = try controller.info()
        precondition(!live.ownerKeyReady)
        print(identity.fingerprint)
    }
} catch ReviewError.unavailable {
    switch mode {
    case "late": precondition(store.key != nil)
    case "refuse": precondition(store.reads == 0)
    default: exit(4)
    }
    print("refused")
} catch SetupError.conflict {
    precondition(mode == "conflict" && store.reads == 0)
    print("conflict")
}
