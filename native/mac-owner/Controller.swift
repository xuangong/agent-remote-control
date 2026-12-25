// One request per connection to the selected Controller's private Unix socket.
import CryptoKit
import Foundation

enum LocalError: Error {
    case offline, wrongController, invalidReply, unavailable, restartUnconfirmed
}

struct ControllerInfo: Decodable {
    struct Build: Decodable, Equatable {
        let version: String
        let revision: String
        let remoteUpdate: Bool
    }
    struct Status: Decodable {
        let phase: String
        let version: String?
        let operationId: String?
    }
    let identity: Build
    let ownerKeyReady: Bool
    let status: Status

    // Local idle and success both occur with unresolved Relay operations on this release.
    var requiresIndependentReview: Bool { identity.version == "0.3.66" }
    var busy: Bool { !["idle", "failed", "succeeded"].contains(status.phase) }
    var valid: Bool {
        identity.version.range(of: #"^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$"#, options: .regularExpression) != nil &&
        identity.revision.count == 40 && identity.revision.allSatisfy { $0.isHexDigit }
    }

    // A newer available release or a queued receipt says nothing about the running build.
    func confirmed(after previous: ControllerInfo) -> Bool {
        valid && ownerKeyReady && status.phase == "succeeded" && status.version == identity.version &&
        status.operationId?.isEmpty == false && status.operationId != previous.status.operationId &&
        previous.identity.version.compare(identity.version, options: .numeric) == .orderedAscending
    }
}

struct StatusChallenge {
    let installation: String
    let nonce: String
    private let identity: Identity

    init(installation: String, nonce: String, identity: Identity) throws {
        guard UUID(uuidString: installation) != nil, nonce.count == 36,
              nonce.range(of: #"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"#,
                          options: .regularExpression) != nil else { throw LocalError.invalidReply }
        self.installation = installation
        self.nonce = nonce
        self.identity = identity
    }

    func sign(using key: Curve25519.Signing.PrivateKey) throws -> String {
        guard Identity(key).der == identity.der else { throw SetupError.conflict }
        let line = #"["arc-local-host-v1","\#(installation)","\#(nonce)",{"command":"team-status"}]"#
        return try key.signature(for: Data(line.utf8)).base64EncodedString()
    }
}

struct LocalController {
    struct Record: Decodable, Equatable {
        let socket: String
        let token: String
        let pid: Int32
        let launcherPid: Int32?
        let supervisor: String?
    }
    let target: Installation
    let record: Record

    init(_ target: Installation) throws {
        let record = try JSONDecoder().decode(Record.self, from: target.daemonRecord())
        guard record.pid > 1, record.token.count == 64, record.token.allSatisfy({ $0.isHexDigit }),
              record.socket.hasPrefix("/"), !record.socket.utf8.contains(0),
              record.socket.hasSuffix("/agent-host-\(target.scope)-\(record.pid).sock")
        else { throw LocalError.wrongController }
        self.target = target
        self.record = record
    }

    private func call(_ action: String, _ fields: [String: Any] = [:]) throws -> Data {
        guard try LocalController(target).record == record else { throw LocalError.wrongController }
        var payload = fields
        payload["action"] = action
        payload["token"] = record.token
        let body = try JSONSerialization.data(withJSONObject: payload)
        return try record.exchange(body)
    }

    func info() throws -> ControllerInfo {
        let result = try JSONDecoder().decode(ControllerInfo.self, from: call("controller-info"))
        guard result.valid else { throw LocalError.invalidReply }
        return result
    }

    func verifyStatus(identity: Identity, approve: (StatusChallenge) throws -> String?) throws -> String? {
        struct ChallengeReply: Decodable {
            struct Body: Decodable { let installationId: String; let nonce: String }
            let result: Body
        }
        struct HostReply: Decodable {
            struct Body: Decodable { let hostId: String }
            let result: Body
        }
        guard try target.existing() == identity.line, try info().ownerKeyReady else { throw LocalError.unavailable }
        let reply = try JSONDecoder().decode(ChallengeReply.self, from: call("owner-challenge")).result
        guard reply.installationId == target.id else { throw LocalError.wrongController }
        let challenge = try StatusChallenge(installation: target.id, nonce: reply.nonce, identity: identity)
        guard let signature = try approve(challenge) else { return nil }
        guard try target.existing() == identity.line, try info().ownerKeyReady else { throw LocalError.unavailable }
        let data = try call("host", ["request": ["command": "team-status"], "nonce": challenge.nonce, "signature": signature])
        let host = try JSONDecoder().decode(HostReply.self, from: data).result.hostId
        guard !host.isEmpty, host.count <= 256, host.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "-_.".contains($0)) })
        else { throw LocalError.invalidReply }
        return host
    }

    // Stop only the already connected daemon. Its loaded KeepAlive job performs the restart.
    func requestRestart(identity: Identity, supervised: (Record, Installation) throws -> Bool) throws {
        struct Stop: Decodable { let stopping: Bool }
        guard record.supervisor == "launchd", try supervised(record, target),
              try target.existing() == identity.line else { throw LocalError.unavailable }
        let current = try info()
        guard !current.busy, !current.ownerKeyReady, current.identity.remoteUpdate else { throw LocalError.unavailable }
        guard try JSONDecoder().decode(Stop.self, from: call("stop")).stopping else { throw LocalError.restartUnconfirmed }
    }
}

private extension LocalController.Record {
    func exchange(_ body: Data) throws -> Data {
        var address = sockaddr_un()
        var metadata = stat()
        guard lstat(socket, &metadata) == 0, metadata.st_mode & S_IFMT == S_IFSOCK,
              metadata.st_uid == getuid(), metadata.st_mode & 0o077 == 0,
              socket.utf8.count < MemoryLayout.size(ofValue: address.sun_path) else { throw LocalError.wrongController }
        address.sun_family = sa_family_t(AF_UNIX)
        address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: socket.utf8) }
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw LocalError.offline }
        defer { close(fd) }
        var timeout = timeval(tv_sec: 3, tv_usec: 0)
        var flag: Int32 = 1
        let size = socklen_t(MemoryLayout<timeval>.size)
        guard setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &flag, 4) == 0,
              setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, size) == 0,
              setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, size) == 0,
              withUnsafePointer(to: &address, { pointer in
                  pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                      Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
                  }
              }) == 0 else { throw LocalError.offline }
        var peer: pid_t = 0, uid: uid_t = 0, gid: gid_t = 0
        var length = socklen_t(MemoryLayout<pid_t>.size)
        guard getpeereid(fd, &uid, &gid) == 0, uid == getuid(),
              getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &peer, &length) == 0, peer == pid
        else { throw LocalError.wrongController }
        guard body.withUnsafeBytes({ Darwin.write(fd, $0.baseAddress, $0.count) }) == body.count,
              shutdown(fd, SHUT_WR) == 0 else { throw LocalError.offline }
        var bytes = [UInt8](repeating: 0, count: 16384)
        var data = Data()
        let deadline = ContinuousClock.now + .seconds(5)
        while data.count < 4_194_304 && ContinuousClock.now < deadline {
            let count = Darwin.read(fd, &bytes, bytes.count)
            if count == 0 { return data }
            guard count > 0 else { throw LocalError.offline }
            data.append(bytes, count: count)
        }
        throw LocalError.invalidReply
    }
}
