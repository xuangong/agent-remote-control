import Foundation

struct Rejection: Error, CustomStringConvertible {
    let description: String
    init(_ reason: String) { description = reason }
}

// The App ID prefix can differ from the Developer ID team. Both are operator inputs.
struct DistributionPolicy {
    static let bundle = "org.orchardworks.arc.owner"
    static let app = "ARC Owner Setup.app"
    let team: String
    let prefix: String

    init(team: String, prefix: String) throws {
        for value in [team, prefix] {
            guard value.utf8.count == 10, value.utf8.allSatisfy({ (65...90).contains($0) || (48...57).contains($0) })
            else { throw Rejection("Specify the ten-character Team ID and App ID prefix from the approved profile.") }
        }
        self.team = team
        self.prefix = prefix
    }

    var identifier: String { prefix + "." + Self.bundle }
    var entitlements: [String: Any] {
        ["com.apple.application-identifier": identifier,
         "com.apple.developer.team-identifier": team,
         "keychain-access-groups": [identifier]]
    }

    // Apple Developer ID intermediate and Developer ID Application leaf.
    var requirement: String {
        """
        anchor apple generic and identifier "\(Self.bundle)" and certificate leaf[subject.OU] = "\(team)" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists
        """
    }

    func checkBundle(_ info: [String: Any]) throws {
        guard info["CFBundleIdentifier"] as? String == Self.bundle,
              info["CFBundlePackageType"] as? String == "APPL",
              info["CFBundleExecutable"] as? String == "OwnerSetup",
              let version = info["CFBundleShortVersionString"] as? String, !version.isEmpty,
              let build = info["CFBundleVersion"] as? String, !build.isEmpty
        else { throw Rejection("Unexpected owner assistant bundle or executable.") }
    }

    func checkProfile(_ profile: [String: Any], leaf: Data? = nil, now: Date = Date()) throws {
        guard profile["TeamIdentifier"] as? [String] == [team],
              profile["ApplicationIdentifierPrefix"] as? [String] == [prefix],
              let platforms = profile["Platform"] as? [String], platforms.contains("OSX"),
              profile["ProvisionsAllDevices"] as? Bool == true, profile["ProvisionedDevices"] == nil,
              let expires = profile["ExpirationDate"] as? Date, now < expires,
              let created = profile["CreationDate"] as? Date, created <= now,
              let certificates = profile["DeveloperCertificates"] as? [Data], !certificates.isEmpty,
              let allowed = profile["Entitlements"] as? [String: Any],
              allowed["com.apple.application-identifier"] as? String == identifier,
              allowed["com.apple.developer.team-identifier"] as? String == team,
              allowed["com.apple.security.get-task-allow"] as? Bool != true,
              allowed["get-task-allow"] as? Bool != true,
              let groups = allowed["keychain-access-groups"] as? [String],
              groups.contains(identifier) || groups.contains(prefix + ".*")
        else { throw Rejection("Expected a current Mac Developer ID profile for the specified team, explicit App ID and Keychain group.") }
        if let leaf, !certificates.contains(leaf) {
            throw Rejection("The signing certificate is absent from the embedded profile.")
        }
    }

    func checkEntitlements(_ signed: [String: Any]) throws {
        guard NSDictionary(dictionary: signed).isEqual(to: entitlements)
        else { throw Rejection("The signed app must have only its App ID, team and single dedicated Keychain group.") }
    }

    func checkSignature(_ details: String) throws {
        let lines = details.components(separatedBy: .newlines)
        guard !lines.contains("Signature=adhoc"),
              lines.contains("Identifier=" + Self.bundle),
              lines.contains("TeamIdentifier=" + team),
              lines.contains(where: { $0.hasPrefix("Authority=Developer ID Application: ") }),
              lines.contains(where: { line in
                  let value = line.dropFirst("Timestamp=".count).trimmingCharacters(in: .whitespaces)
                  return line.hasPrefix("Timestamp=") && !value.isEmpty && value.lowercased() != "none"
              }),
              lines.contains(where: { $0.hasPrefix("CodeDirectory ") && $0.range(of: #"[(,]runtime[,)]"#, options: .regularExpression) != nil })
        else { throw Rejection("Developer ID Application signature, requested team, hardened runtime and secure timestamp required.") }
    }
}
