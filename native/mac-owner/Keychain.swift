// The app's sole entitlement group isolates this non-syncing software key.
import CryptoKit
import LocalAuthentication
import Security

struct Keychain: OwnerStore {
    let installation: String
    let context: LAContext

    // Refuse generic signing identities and shared access groups before creating a key.
    static func hasDedicatedGroup() -> Bool {
        guard let task = SecTaskCreateFromSelf(nil),
              let identifier = SecTaskCopyValueForEntitlement(task, "com.apple.application-identifier" as CFString, nil) as? String,
              identifier.hasSuffix(".org.orchardworks.arc.owner"),
              let groups = SecTaskCopyValueForEntitlement(task, "keychain-access-groups" as CFString, nil) as? [String],
              groups == [identifier] else { return false }
        return true
    }

    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "org.orchardworks.arc.owner.local.v1",
            kSecAttrAccount as String: installation,
            kSecUseDataProtectionKeychain as String: true,
            kSecAttrSynchronizable as String: false,
            kSecUseAuthenticationContext as String: context
        ]
    }

    private func load() throws -> Curve25519.Signing.PrivateKey? {
        var request = query
        request[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, var data = result as? Data else { throw SetupError.storage }
        defer { data.resetBytes(in: data.indices) }
        return try Curve25519.Signing.PrivateKey(rawRepresentation: data)
    }

    func read() throws -> Identity? {
        try load().map(Identity.init)
    }

    func signStatus(_ challenge: StatusChallenge) throws -> String {
        guard installation == challenge.installation, let key = try load() else { throw SetupError.missingSigner }
        return try challenge.sign(using: key)
    }

    func create() throws {
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                           .userPresence, nil) else { throw SetupError.storage }
        var request = query
        request[kSecAttrAccessControl as String] = access
        request[kSecValueData as String] = Curve25519.Signing.PrivateKey().rawRepresentation
        guard SecItemAdd(request as CFDictionary, nil) == errSecSuccess else { throw SetupError.storage }
    }
}
