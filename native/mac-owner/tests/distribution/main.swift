// Synthetic public metadata only. No identities, signing service or Keychain.
import Foundation

func rejects(_ operation: () throws -> Void) {
    do { try operation(); fatalError("Expected rejection") } catch {}
}

let team = "ABCDE12345", prefix = "FGHIJ12345"
let policy = try DistributionPolicy(team: team, prefix: prefix)
let profileEntitlements: [String: Any] = [
    "com.apple.application-identifier": prefix + ".org.orchardworks.arc.owner",
    "com.apple.developer.team-identifier": team,
    "keychain-access-groups": [prefix + ".*"]
]
let now = Date()
let leaf = Data([1, 2, 3])
let profile: [String: Any] = [
    "TeamIdentifier": [team], "ApplicationIdentifierPrefix": [prefix], "Platform": ["OSX"],
    "ProvisionsAllDevices": true, "DeveloperCertificates": [leaf], "Entitlements": profileEntitlements,
    "CreationDate": now.addingTimeInterval(-60), "ExpirationDate": now.addingTimeInterval(3600)
]
try policy.checkProfile(profile, leaf: leaf)
for (field, value) in [
    ("TeamIdentifier", [prefix] as Any), ("ApplicationIdentifierPrefix", [team]), ("Platform", ["iOS"]),
    ("ProvisionsAllDevices", false), ("ProvisionedDevices", ["fixture"]), ("DeveloperCertificates", [Data([2])]),
    ("ExpirationDate", now), ("CreationDate", now.addingTimeInterval(60))
] {
    var invalid = profile
    invalid[field] = value
    rejects { try policy.checkProfile(invalid, leaf: leaf) }
}
for (field, value) in [
    ("com.apple.application-identifier", prefix + ".*" as Any),
    ("com.apple.developer.team-identifier", prefix), ("keychain-access-groups", [team + ".*"]),
    ("com.apple.security.get-task-allow", true)
] {
    var invalid = profile
    var grants = profileEntitlements
    grants[field] = value
    invalid["Entitlements"] = grants
    rejects { try policy.checkProfile(invalid, leaf: leaf) }
}
try policy.checkEntitlements(policy.entitlements)
rejects { try policy.checkEntitlements(profileEntitlements) }
for (field, value) in [
    ("keychain-access-groups", [policy.identifier, "other"] as Any),
    ("com.apple.developer.team-identifier", prefix),
    ("com.apple.security.get-task-allow", true),
    ("com.apple.security.cs.disable-library-validation", true)
] {
    var signed = policy.entitlements
    signed[field] = value
    rejects { try policy.checkEntitlements(signed) }
}
rejects { _ = try DistributionPolicy(team: "lowercase1", prefix: prefix) }
rejects { _ = try DistributionPolicy(team: team, prefix: "BAD/INPUT!") }
let bundle = ["CFBundleIdentifier": DistributionPolicy.bundle, "CFBundlePackageType": "APPL", "CFBundleExecutable": "OwnerSetup",
              "CFBundleVersion": "2", "CFBundleShortVersionString": "1.1"]
try policy.checkBundle(bundle)
for field in bundle.keys {
    rejects { try policy.checkBundle(bundle.filter { $0.key != field }) }
}
rejects { try policy.checkBundle(bundle.merging(["CFBundleExecutable": "Other"]) { _, new in new }) }
let signature = [
    "Identifier=" + DistributionPolicy.bundle, "TeamIdentifier=" + team, "Authority=Developer ID Application: Test",
    "Timestamp=Dec 24, 2026", "CodeDirectory v=20500 size=123 flags=0x10000(runtime) hashes=1+0"
]
try policy.checkSignature(signature.joined(separator: "\n"))
rejects { try policy.checkSignature(signature.joined(separator: "\n").replacingOccurrences(of: "Dec 24, 2026", with: "none")) }
for line in signature {
    rejects { try policy.checkSignature(signature.filter { $0 != line }.joined(separator: "\n")) }
}
rejects { try policy.checkSignature((signature + ["Signature=adhoc"]).joined(separator: "\n")) }
print("Distribution policy accepted matching metadata and refused mismatched or incomplete evidence.")
