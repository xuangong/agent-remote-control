import Foundation
import CryptoKit

let usage = """
Usage (absolute paths):
  distribute.sh preflight TEAM PREFIX [APP]
  distribute.sh prepare TEAM PREFIX PROFILE NEW_DIRECTORY
  distribute.sh package TEAM PREFIX APP NEW_ZIP
"""
nonisolated let scratch = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)

func absolute(_ value: String) throws -> URL {
    guard value.hasPrefix("/"), !value.utf8.contains(10) else { throw Rejection(usage) }
    return URL(fileURLWithPath: value).standardizedFileURL
}

func regular(_ url: URL, directory: Bool = false) throws {
    let expected: FileAttributeType = directory ? .typeDirectory : .typeRegular
    guard try FileManager.default.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType == expected
    else { throw Rejection("Expected a local, non-link path at " + url.path) }
}

// Separate the machine-readable stdout from diagnostic metadata on stderr.
// Files avoid a pipe capacity limit when inspecting provisioning profiles.
@discardableResult
func run(_ executable: String, _ arguments: [String], timeout: Int = 45) throws -> (output: Data, details: String) {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: executable)
    task.arguments = arguments
    task.standardInput = FileHandle.nullDevice
    task.environment = ["LC_ALL": "C", "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
                        "HOME": scratch.path, "TMPDIR": scratch.path]
    func sink() throws -> FileHandle {
        let file = scratch.appendingPathComponent(UUID().uuidString)
        try Data().write(to: file, options: .withoutOverwriting)
        return try FileHandle(forUpdating: file)
    }
    let output = try sink(), diagnostic = try sink()
    defer { try? output.close(); try? diagnostic.close() }
    task.standardOutput = output
    task.standardError = diagnostic
    let done = DispatchSemaphore(value: 0)
    task.terminationHandler = { _ in done.signal() }
    try task.run()
    let name = executable + " " + (arguments.first ?? "")
    guard done.wait(timeout: .now() + .seconds(timeout)) == .success else {
        task.terminate()
        throw Rejection(name + " timed out.")
    }
    guard task.terminationStatus == 0 else { throw Rejection(name + " failed (exit \(task.terminationStatus)).") }
    try output.seek(toOffset: 0)
    try diagnostic.seek(toOffset: 0)
    return (output.readDataToEndOfFile(), String(decoding: diagnostic.readDataToEndOfFile(), as: UTF8.self))
}

func plist(_ data: Data) throws -> [String: Any] {
    guard let value = try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
    else { throw Rejection("Invalid property list.") }
    return value
}

func build(_ directory: URL) throws -> URL {
    try run("/bin/sh", ["build.sh", directory.path], timeout: 120)
    return directory.appendingPathComponent(DistributionPolicy.app)
}

func checkLayout(_ app: URL, policy: DistributionPolicy) throws {
    guard app.lastPathComponent == DistributionPolicy.app else { throw Rejection("Unexpected app name.") }
    try regular(app, directory: true)
    let folders = Set(["Contents", "Contents/MacOS", "Contents/_CodeSignature"])
    let files = Set(["Contents/Info.plist", "Contents/MacOS/OwnerSetup", "Contents/embedded.provisionprofile",
                     "Contents/_CodeSignature/CodeResources", "Contents/CodeResources"])
    for path in try FileManager.default.subpathsOfDirectory(atPath: app.path) {
        guard files.contains(path) || folders.contains(path) else { throw Rejection("Unexpected bundle content: " + path) }
        try regular(app.appendingPathComponent(path), directory: folders.contains(path))
    }
    try policy.checkBundle(plist(Data(contentsOf: app.appendingPathComponent("Contents/Info.plist"))))
    guard FileManager.default.isExecutableFile(atPath: app.appendingPathComponent("Contents/MacOS/OwnerSetup").path)
    else { throw Rejection("OwnerSetup executable missing.") }
}

func decodeProfile(_ file: URL) throws -> [String: Any] {
    try regular(file)
    return try plist(run("/usr/bin/security", ["cms", "-D", "-i", file.path]).output)
}

// This offline inspection does not request an identity, access a Keychain or contact Apple.
func inspect(_ app: URL, policy: DistributionPolicy) throws {
    try checkLayout(app, policy: policy)
    let details = try run("/usr/bin/codesign", ["--display", "--verbose=4", app.path]).details
    try policy.checkSignature(details)
    let signed = try run("/usr/bin/codesign", ["--display", "--entitlements", "-", "--xml", app.path]).output
    guard !signed.isEmpty else { throw Rejection("Signed entitlements missing.") }
    try policy.checkEntitlements(plist(signed))
    try regular(app.appendingPathComponent("Contents/embedded.provisionprofile"))
    try regular(app.appendingPathComponent("Contents/_CodeSignature/CodeResources"))
}

func verifyForDistribution(_ app: URL, policy: DistributionPolicy) throws {
    try inspect(app, policy: policy)
    try run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R=" + policy.requirement, app.path])
    let prefix = scratch.appendingPathComponent(UUID().uuidString).path
    try run("/usr/bin/codesign", ["--display", "--extract-certificates=" + prefix, app.path])
    let leaf = try Data(contentsOf: URL(fileURLWithPath: prefix + "0"))
    guard !leaf.isEmpty else { throw Rejection("Missing signing certificate.") }
    try policy.checkProfile(decodeProfile(app.appendingPathComponent("Contents/embedded.provisionprofile")), leaf: leaf)
    try run("/usr/bin/xcrun", ["stapler", "validate", app.path], timeout: 90)
    let assessment = try run("/usr/sbin/spctl", ["--assess", "--type", "execute", "--verbose=4", app.path])
    guard assessment.details.components(separatedBy: .newlines).contains("source=Notarized Developer ID")
    else { throw Rejection("Gatekeeper did not confirm Notarized Developer ID.") }
}

func package(_ app: URL, to output: URL, policy: DistributionPolicy) throws {
    guard output.pathExtension == "zip", !FileManager.default.fileExists(atPath: output.path)
    else { throw Rejection("Choose a new .zip path. Existing files are never replaced.") }
    let parent = output.deletingLastPathComponent().resolvingSymlinksInPath()
    let appPath = app.resolvingSymlinksInPath().path + "/"
    guard !(parent.path + "/").hasPrefix(appPath) else { throw Rejection("Write the ZIP outside the app.") }
    try verifyForDistribution(app, policy: policy)
    let archive = scratch.appendingPathComponent("distribution.zip")
    try run("/usr/bin/ditto", ["-c", "-k", "--keepParent", app.path, archive.path])
    let extracted = scratch.appendingPathComponent("extracted")
    try run("/usr/bin/ditto", ["-x", "-k", archive.path, extracted.path])
    guard try FileManager.default.contentsOfDirectory(atPath: extracted.path) == [DistributionPolicy.app]
    else { throw Rejection("The ZIP must contain only the app.") }
    try verifyForDistribution(extracted.appendingPathComponent(DistributionPolicy.app), policy: policy)
    let bytes = try Data(contentsOf: archive)
    try bytes.write(to: output, options: .withoutOverwriting)
    print("Verified package \(output.path)")
    print("SHA-256 " + SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined())
}

func command(_ args: [String]) throws {
    guard args.count >= 3 else { throw Rejection(usage) }
    let policy = try DistributionPolicy(team: args[1], prefix: args[2])
    switch (args[0], args.count) {
    case ("preflight", 3), ("preflight", 4):
        for tool in ["swiftc", "notarytool", "stapler"] {
            try run("/usr/bin/xcrun", ["--find", tool])
        }
        for tool in ["codesign", "security", "spctl", "ditto"] {
            guard FileManager.default.isExecutableFile(atPath: "/usr/bin/" + tool) || FileManager.default.isExecutableFile(atPath: "/usr/sbin/" + tool)
            else { throw Rejection("Missing tool " + tool) }
        }
        let app = try args.count == 4 ? absolute(args[3]) : build(scratch)
        print("Developer tools available. Inspecting " + app.lastPathComponent)
        print("Expected team " + policy.team + ", App ID and sole Keychain group " + policy.identifier)
        for item in ["Contents/embedded.provisionprofile", "Contents/_CodeSignature/CodeResources"] {
            if !FileManager.default.fileExists(atPath: app.appendingPathComponent(item).path) {
                print("Missing " + item)
            }
        }
        try inspect(app, policy: policy)
        print("Static metadata passed. Distribution requires the separate package checks.")
    case ("prepare", 5):
        let profile = try absolute(args[3]), directory = try absolute(args[4])
        try regular(profile)
        guard !FileManager.default.fileExists(atPath: directory.path) else { throw Rejection("Use a new staging directory.") }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        let app = try build(directory)
        try checkLayout(app, policy: policy)
        let embedded = app.appendingPathComponent("Contents/embedded.provisionprofile")
        try Data(contentsOf: profile).write(to: embedded, options: .withoutOverwriting)
        try policy.checkProfile(decodeProfile(embedded))
        let data = try PropertyListSerialization.data(fromPropertyList: policy.entitlements, format: .xml, options: 0)
        try data.write(to: directory.appendingPathComponent("OwnerSetup.entitlements"), options: .withoutOverwriting)
        print("Prepared unsigned staging files. Sign the complete app, notarize and staple before packaging.")
    case ("package", 5):
        try package(absolute(args[3]), to: absolute(args[4]), policy: policy)
    default: throw Rejection(usage)
    }
}

do {
    try command(Array(CommandLine.arguments.dropFirst(2)))
} catch {
    FileHandle.standardError.write(Data("Distribution blocked. \(error)\n".utf8))
    exit(1)
}
