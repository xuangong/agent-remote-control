import Foundation

enum LaunchAgent {
    static func matches(plist data: Data, installation: Installation, label: String) throws -> Bool {
        let plist = try PropertyListSerialization.propertyList(from: data, format: nil)
        guard let job = plist as? [String: Any], job["Label"] as? String == label,
              job["KeepAlive"] as? Bool == true,
              let args = job["ProgramArguments"] as? [String], args.count == 3, args.last == "_serve",
              let env = job["EnvironmentVariables"] as? [String: String],
              env["AGENT_HOST_STATE_DIR"] == installation.path, env["AGENT_HOST_LAUNCHD"] == "1" else { return false }
        return true
    }

    // Never bootstrap, unload, signal a PID or replace a job. Ask only about this user's selected label.
    static func loaded(_ record: LocalController.Record, _ target: Installation) throws -> Bool {
        guard record.supervisor == "launchd", let pid = record.launcherPid, pid > 1 else { return false }
        let label = "org.agent-remote-control." + target.scope
        let path = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/LaunchAgents/\(label).plist").path
        var info = stat()
        guard lstat(path, &info) == 0, info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG,
              info.st_mode & 0o022 == 0, info.st_size < 65536,
              try matches(plist: Data(contentsOf: URL(fileURLWithPath: path)), installation: target, label: label)
        else { return false }
        let task = Process(), pipe = Pipe()
        task.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        task.arguments = ["list", label]
        task.environment = [:]
        task.standardOutput = pipe
        task.standardError = FileHandle.nullDevice
        let done = DispatchSemaphore(value: 0)
        task.terminationHandler = { _ in done.signal() }
        try task.run()
        guard done.wait(timeout: .now() + 3) == .success else { task.terminate(); return false }
        guard task.terminationStatus == 0,
              let text = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) else { return false }
        return text.split(separator: "\n").contains {
            $0.trimmingCharacters(in: .whitespaces) == "\"PID\" = \(pid);"
        }
    }
}
