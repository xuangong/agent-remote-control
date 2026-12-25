// First enrollment for one existing local Controller installation.
import CryptoKit
import Foundation

enum SetupError: Error {
    case unsafeInstallation, unsafeAnchor, conflict, missingSigner, storage, interrupted
}

struct Identity {
    let der: Data

    // RFC 8410 SubjectPublicKeyInfo, id-Ed25519 with absent parameters.
    static let spkiPrefix = Data([0x30, 0x2a, 0x30, 5, 6, 3, 0x2b, 0x65, 0x70, 3, 0x21, 0])

    init(_ key: Curve25519.Signing.PrivateKey) {
        der = Self.spkiPrefix + key.publicKey.rawRepresentation
    }

    var line: String { der.base64EncodedString() }
    var fingerprint: String { SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined() }
}

protocol OwnerStore {
    func read() throws -> Identity?
    func create() throws
}

final class Installation {
    let path: String
    let id: String
    private let directory: Int32
    private let anchor = "owner-public-key.spki"

    init(path: String) throws {
        guard path.hasPrefix("/"), !path.unicodeScalars.contains(where: {
            CharacterSet.controlCharacters.contains($0)
        }) else { throw SetupError.unsafeInstallation }
        let fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC)
        guard fd >= 0 else { throw SetupError.unsafeInstallation }
        do {
            try Self.validate(fd)
            guard let value = try Self.read(fd, "installation-id", limit: 128),
                  UUID(uuidString: value) != nil else { throw SetupError.unsafeInstallation }
            directory = fd
            id = value
            self.path = path
        } catch {
            close(fd)
            throw SetupError.unsafeInstallation
        }
    }

    deinit { close(directory) }

    private static func validate(_ fd: Int32) throws {
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_uid == getuid(), info.st_mode & 0o022 == 0
        else { throw SetupError.unsafeInstallation }
    }

    private static func read(_ fd: Int32, _ name: String, limit: Int, privateFile: Bool = false) throws -> String? {
        let file = openat(fd, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        if file < 0 && errno == ENOENT { return nil }
        guard file >= 0 else { throw SetupError.unsafeAnchor }
        defer { close(file) }
        var info = stat()
        guard fstat(file, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_nlink == 1, info.st_size <= limit, !privateFile || info.st_mode & 0o077 == 0,
              (try? validate(file)) != nil else { throw SetupError.unsafeAnchor }
        var bytes = [UInt8](repeating: 0, count: limit + 1)
        let count = Darwin.read(file, &bytes, limit + 1)
        guard count > 0, count == info.st_size,
              var value = String(bytes: bytes.prefix(count), encoding: .ascii) else {
            throw SetupError.unsafeAnchor
        }
        if value.last == "\n" || value.last == "\r\n" { value.removeLast() }
        return value
    }

    func existing() throws -> String? {
        let current = try Installation(path: path)
        var before = stat(), now = stat()
        guard current.id == id, fstat(directory, &before) == 0, fstat(current.directory, &now) == 0,
              before.st_dev == now.st_dev, before.st_ino == now.st_ino else { throw SetupError.unsafeInstallation }
        return try Self.read(directory, anchor, limit: 62)
    }

    func daemonRecord() throws -> Data {
        _ = try existing()
        guard let value = try Self.read(directory, "daemon.json", limit: 4096, privateFile: true)
        else { throw LocalError.offline }
        return Data(value.utf8)
    }

    var scope: String {
        SHA256.hash(data: Data(path.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    private func publish(_ identity: Identity) throws {
        let temporary = ".owner-\(UUID().uuidString)"
        let file = openat(directory, temporary, O_CREAT | O_EXCL | O_WRONLY | O_CLOEXEC, 0o600)
        guard file >= 0 else { throw SetupError.interrupted }
        defer {
            close(file)
            unlinkat(directory, temporary, 0)
        }
        let bytes = Data((identity.line + "\n").utf8)
        guard bytes.withUnsafeBytes({ write(file, $0.baseAddress, $0.count) }) == bytes.count,
              fsync(file) == 0, try existing() == nil,
              renameatx_np(directory, temporary, directory, anchor, UInt32(RENAME_EXCL)) == 0,
              try existing() == identity.line else { throw SetupError.interrupted }
    }

    func enroll(store: OwnerStore, beforePublish: () throws -> Void = {}, approve: (Bool) throws -> Bool) throws -> Identity? {
        let original = try existing()
        guard try approve(original != nil) else { return nil }
        guard try existing() == original else { throw SetupError.conflict }
        var identity = try store.read()
        if identity == nil {
            guard original == nil else { throw SetupError.missingSigner }
            try store.create()
            identity = try store.read()
        }
        guard let identity else { throw SetupError.storage }
        if let original {
            guard original == identity.line, try existing() == original else { throw SetupError.conflict }
        } else {
            try beforePublish()
            try publish(identity)
        }
        return identity
    }
}
