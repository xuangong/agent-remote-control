// Read-only consumer of the independent owner gateway. A local idle state cannot
// distinguish an unknown Relay operation from an installation with no request.
import CryptoKit
import Foundation

enum ReviewError: Error {
    case unavailable
}

private func requireReview(_ valid: Bool) throws {
    if !valid { throw ReviewError.unavailable }
}

private func digest(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

private func validDigest(_ value: String) -> Bool {
    value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

private func validID(_ text: String) -> Bool {
    (8...128).contains(text.utf8.count) && text.allSatisfy {
        $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_")
    }
}

private struct UpdateBinding: Decodable, Equatable {
    struct Operation: Decodable, Equatable {
        let id: String
        let requestedAt: Int64
    }
    let installation, version, revision: String
    let operation: Operation
}

private struct Capture: Decodable, Equatable {
    struct Writers: Decodable, Equatable {
        let controller, launcher: Int32
        let groups, children: [Int32]
    }
    let domain, attemptId, machine, host, hostId, installation, stateDir: String
    let node, launcher, launcherDigest, headDigest, oldConnection, boot: String
    let generation: Int64
    let serviceUid: UInt32
    let writers: Writers
    let completedUpdate, pendingUpdate: UpdateBinding
}

private struct Config: Decodable {
    let request: Capture
    let anchors: [String: String]
}

private struct Snapshot: Decodable {
    struct Lease: Decodable, Equatable {
        let request: Capture
        let configDigest, currentBoot: String
        let startedAt, expiresAt: Int64
        let exclusive: Bool
    }
    let active: Lease
    let now: Int64
    let revoked: Bool
}

private struct Receipt: Decodable {
    struct Body: Decodable {
        let domain, captureDigest: String
        let at: Int64
    }
    let body: Body
    let signature: String
}

private struct Inventory: Decodable {
    let host, hostId, installation, connection, phase, revision: String
    let online, fenced: Bool
    let generation: Int64
    let completedUpdate, pendingUpdate: UpdateBinding
    let live: Build
    struct Build: Decodable { let version, revision: String }
}

private func bootID() throws -> String {
    var bytes = [CChar](repeating: 0, count: 64)
    var length = bytes.count
    try requireReview(sysctlbyname("kern.bootsessionuuid", &bytes, &length, nil, 0) == 0 && length == 37)
    return String(decoding: bytes.prefix(36).map { UInt8(bitPattern: $0) }, as: UTF8.self)
}

private func readPrivate(_ path: String) throws -> Data {
    let fd = open(path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW_ANY | O_NONBLOCK)
    guard fd >= 0 else { throw ReviewError.unavailable }
    defer { close(fd) }
    var s = stat()
    try requireReview(fstat(fd, &s) == 0 && s.st_mode & S_IFMT == S_IFREG && s.st_nlink == 1 &&
                      s.st_uid == getuid() && s.st_mode & 0o022 == 0 && s.st_size > 0 && s.st_size <= 65536)
    var data = Data(count: Int(s.st_size))
    let size = data.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
    try requireReview(size == s.st_size)
    return data
}

// Match the original supervised launcher and its child without collecting environment variables.
private func checkCommand(_ pid: Int32, node: String, script: String) throws {
    let task = Process(), pipe = Pipe()
    task.executableURL = URL(fileURLWithPath: "/bin/ps")
    task.arguments = ["-ww", "-p", String(pid), "-o", "command="]
    task.environment = [:]
    task.standardOutput = pipe
    task.standardError = FileHandle.nullDevice
    let done = DispatchSemaphore(value: 0)
    task.terminationHandler = { _ in done.signal() }
    try task.run()
    guard done.wait(timeout: .now() + 2) == .success else {
        task.terminate()
        throw ReviewError.unavailable
    }
    let expected = Data((node + " " + script + " _serve\n").utf8)
    try requireReview(task.terminationStatus == 0 && pipe.fileHandleForReading.readDataToEndOfFile() == expected)
}

private extension Capture {
    func validate(_ controller: LocalController) throws {
        let target = controller.target
        let old = completedUpdate, pending = pendingUpdate
        let info = try controller.info()
        try requireReview(domain == "arc-mac-owner-retained-v1" && validID(attemptId) && validDigest(machine) &&
                          generation > 0 && validID(oldConnection) && validID(hostId) && serviceUid == getuid())
        try requireReview(host == digest(JSONEncoder().encode([hostId])) &&
                          installation == digest(JSONEncoder().encode([target.id])) && stateDir == target.path)
        try requireReview(old.installation == installation && pending.installation == installation &&
                          old.version == "0.3.66" && pending.version == "0.3.67" &&
                          old.revision == "2665e0eb0b77c5f0004239a3bc93febf0a6ac82a" &&
                          pending.revision == "51c093529481d750064ed492051c4589663a3739" &&
                          validID(old.operation.id) && validID(pending.operation.id) &&
                          old.operation.id != pending.operation.id && old.operation.requestedAt > 0)
        try requireReview(info.identity.remoteUpdate && info.identity.version == old.version &&
                          info.identity.revision == old.revision && !info.ownerKeyReady &&
                          (info.status.phase == "idle" || (info.status.phase == "succeeded" &&
                            info.status.operationId == old.operation.id && info.status.version == old.version)))
        let observedBoot = try bootID()
        try requireReview(boot == observedBoot && controller.record.pid == writers.controller &&
                          controller.record.launcherPid == writers.launcher && writers.launcher > 1 &&
                          controller.record.supervisor == "launchd" && launcher.hasPrefix("/") && node.hasPrefix("/"))
        var process = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        try requireReview(proc_pidinfo(writers.controller, PROC_PIDTBSDINFO, 0, &process, size) == size &&
                          process.pbi_uid == serviceUid && process.pbi_ppid == writers.launcher)
        try requireReview(writers.groups.allSatisfy { $0 > 1 } &&
                          ([writers.launcher, writers.controller] + writers.children).allSatisfy {
                              $0 > 1 && writers.groups.contains(getpgid($0))
                          })
        let base = target.path + "/controller-updates/"
        let cli = base + "packages/0.3.66/node_modules/@orchardworks/agent-remote-controller/dist/cli.js"
        try checkCommand(writers.launcher, node: node, script: launcher)
        try checkCommand(writers.controller, node: node, script: cli)
        let head = try readPrivate(base + "status.json")
        let script = try readPrivate(launcher)
        // Accept the operation-aware launcher reviewed by sealLegacyUpdate, ignoring its package stamp.
        let normalized = String(decoding: script, as: UTF8.self).replacingOccurrences(
            of: #"const launcherVersion = "0\.3\.[0-9]+";"#, with: "const launcherVersion = /* launcher-version */ undefined;",
            options: .regularExpression)
        try requireReview(digest(head) == headDigest && digest(script) == launcherDigest &&
                          digest(Data(normalized.utf8)) == "5c71f7471ac8a892cb87bc16cd6962c4862fdfb3f5df5cc3c17589450ee6b0ee")
        struct Head: Decodable {
            struct Activation: Decodable { let installationId: String; let dispatched: Bool }
            let phase, version, operationId: String
            let updatedAt: Int64
            let activation: Activation?
        }
        let status = try JSONDecoder().decode(Head.self, from: head)
        let pointer = try JSONDecoder().decode([String: String].self, from: readPrivate(base + "current.json"))
        try requireReview(pointer == ["version": old.version] && status.phase == "succeeded" &&
                          status.operationId == old.operation.id && status.version == old.version &&
                          status.updatedAt > old.operation.requestedAt && status.updatedAt < pending.operation.requestedAt)
        if let activation = status.activation {
            try requireReview(activation.installationId == target.id && activation.dispatched)
        }
        for name in ["activation.json", "reinstall.json"] {
            var s = stat()
            try requireReview(lstat(base + name, &s) != 0 && errno == ENOENT)
        }
    }
}

// The configuration digest must arrive separately from an independent operator.
// The gateway retains both the exact capture and its signed retention time.
struct LegacyReview {
    let directory, pin: String

    struct Review: Equatable {
        let host, operation, connection, boot, receipt: String
        let generation, startedAt, expiresAt: Int64
    }

    // No restart, RPC mutation or recovery authorization belongs to this path.
    func register(_ controller: LocalController, reviewed: Review, store: OwnerStore,
                  authorized: () -> Bool) throws -> Identity? {
        func revalidate() throws {
            guard authorized(), try check(controller) == reviewed, authorized() else { throw ReviewError.unavailable }
        }
        guard authorized() else { return nil }
        return try controller.target.enroll(store: store, beforePublish: revalidate) { exists in
            guard !exists else { throw SetupError.conflict }
            try revalidate()
            return true
        }
    }

    private typealias PublicKey = Curve25519.Signing.PublicKey

    private func anchor(_ config: Config, _ name: String) throws -> PublicKey {
        guard let value = config.anchors[name], let der = Data(base64Encoded: value),
              der.base64EncodedString() == value, der.count == 44, der.prefix(12) == Identity.spkiPrefix
        else { throw ReviewError.unavailable }
        return try PublicKey(rawRepresentation: der.suffix(32))
    }

    private func get(_ route: String, _ key: PublicKey?) throws -> Data {
        let socket = directory + "/observer.sock"
        var parent = stat(), s = stat()
        guard let canonical = realpath(directory, nil) else { throw ReviewError.unavailable }
        defer { free(canonical) }
        try requireReview(String(cString: canonical) == directory &&
                          lstat(directory, &parent) == 0 && parent.st_uid == getuid() &&
                          parent.st_mode & S_IFMT == S_IFDIR && parent.st_mode & 0o7777 == 0o700 &&
                          socket.utf8.count < 104 && lstat(socket, &s) == 0 && s.st_uid == getuid() &&
                          s.st_mode & S_IFMT == S_IFSOCK && s.st_mode & 0o7777 == 0o600)
        let nonce = UUID().uuidString.lowercased()
        let task = Process(), pipe = Pipe()
        task.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
        task.arguments = ["-q", "--silent", "--fail", "--include", "--noproxy", "*",
                          "--max-time", "2", "--max-filesize", "65536", "--unix-socket", socket,
                          "-H", "X-Arc-Nonce: " + nonce, "http://localhost/v1/" + route]
        task.environment = [:]
        task.standardOutput = pipe
        task.standardError = FileHandle.nullDevice
        task.standardInput = FileHandle.nullDevice
        try task.run()
        defer { if task.isRunning { task.terminate() } }
        var response = Data()
        while let part = try pipe.fileHandleForReading.read(upToCount: 8192), !part.isEmpty {
            response.append(part)
            try requireReview(response.count <= 69632)
        }
        task.waitUntilExit()
        guard task.terminationStatus == 0,
              let split = response.range(of: Data("\r\n\r\n".utf8)),
              let header = String(data: response[..<split.lowerBound], encoding: .ascii) else {
            throw ReviewError.unavailable
        }
        let lines = header.components(separatedBy: "\r\n")
        let bytes = response.subdata(in: split.upperBound..<response.endIndex)
        let proofs = lines.filter { $0.lowercased().hasPrefix("x-arc-proof:") }
        try requireReview(lines.first == "HTTP/1.1 200 OK" && lines.contains("x-arc-nonce: " + nonce) &&
                          proofs.count == 1 && (1...65536).contains(bytes.count))
        let value = String(proofs[0].dropFirst("x-arc-proof: ".count))
        guard let signature = Data(base64Encoded: value), signature.count == 64,
              signature.base64EncodedString() == value else { throw ReviewError.unavailable }
        let verifier: PublicKey
        if let key {
            verifier = key
        } else {
            // Only the independently supplied pin can introduce the bridge identity.
            try requireReview(route == "archive/" + pin && digest(bytes) == pin)
            verifier = try anchor(JSONDecoder().decode(Config.self, from: bytes), "bridge")
        }
        let payload = #"["arc-mac-owner-read-v1","\#(pin)","\#(nonce)","/v1/\#(route)","\#(digest(bytes))"]"#
        try requireReview(verifier.isValidSignature(signature, for: Data(payload.utf8)))
        return bytes
    }

    private func inventory(_ request: Capture, _ bridge: PublicKey) throws {
        let bytes = try get("inventory/" + request.host, bridge)
        let view = try JSONDecoder().decode(Inventory.self, from: bytes)
        guard let fields = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              ["approval", "isolatedUpdate", "refusedUpdate"].allSatisfy({ fields[$0] == nil }) else {
            throw ReviewError.unavailable
        }
        try requireReview(view.host == request.host && view.hostId == request.hostId &&
                          view.installation == request.installation && view.connection == request.oldConnection &&
                          view.online && !view.fenced && view.phase == "open" && view.generation == request.generation &&
                          view.revision == request.completedUpdate.revision && view.live.revision == view.revision &&
                          view.live.version == request.completedUpdate.version &&
                          view.completedUpdate == request.completedUpdate && view.pendingUpdate == request.pendingUpdate)
    }

    private func active(_ bridge: PublicKey) throws -> Snapshot {
        let snapshot = try JSONDecoder().decode(Snapshot.self, from: get("active", bridge))
        let lease = snapshot.active
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        try requireReview(!snapshot.revoked && lease.exclusive && lease.configDigest == pin &&
                          lease.currentBoot == lease.request.boot && lease.startedAt > 0 &&
                          lease.expiresAt > lease.startedAt && lease.expiresAt - lease.startedAt <= 120000 &&
                          lease.startedAt <= snapshot.now && snapshot.now < lease.expiresAt &&
                          lease.startedAt <= now && now < lease.expiresAt)
        return snapshot
    }

    func check(_ controller: LocalController) throws -> Review {
        do {
            let start = ContinuousClock.now
            try requireReview(validDigest(pin))
            let capture = try get("archive/" + pin, nil)
            let config = try JSONDecoder().decode(Config.self, from: capture)
            let bridge = try anchor(config, "bridge")
            let key = try anchor(config, "retained")
            try requireReview(config.anchors.count == 2 && bridge.rawRepresentation != key.rawRepresentation)
            let first = try active(bridge)
            let request = config.request
            try requireReview(request == first.active.request && request.pendingUpdate.operation.requestedAt < first.active.startedAt)
            try request.validate(controller)
            try inventory(request, bridge)
            let reports = try JSONDecoder().decode([String: Receipt].self, from: get("reports", bridge))
            guard let receipt = reports["retained"], receipt.body.domain == "arc-shutdown-retained-v1",
                  receipt.body.captureDigest == pin, receipt.body.at >= first.active.startedAt,
                  receipt.body.at <= first.now, let signature = Data(base64Encoded: receipt.signature),
                  signature.base64EncodedString() == receipt.signature else { throw ReviewError.unavailable }
            let body = #"{"domain":"arc-shutdown-retained-v1","captureDigest":"\#(pin)","at":\#(receipt.body.at)}"#
            try requireReview(key.isValidSignature(signature, for: Data(body.utf8)))
            let bytes = Data(#"{"body":\#(body),"signature":"\#(receipt.signature)"}"#.utf8)
            let receiptID = digest(bytes)
            try requireReview(try get("archive/" + receiptID, bridge) == bytes)
            try inventory(request, bridge)
            try request.validate(controller)
            let end = try active(bridge)
            try requireReview(first.active == end.active && end.now >= first.now &&
                              ContinuousClock.now - start < .seconds(30))
            return Review(host: request.hostId, operation: request.pendingUpdate.operation.id,
                          connection: request.oldConnection, boot: request.boot, receipt: receiptID,
                          generation: request.generation, startedAt: first.active.startedAt, expiresAt: first.active.expiresAt)
        } catch { throw ReviewError.unavailable }
    }
}
