/** A native process this Controller started for a session and still tracks. */
export interface TrackedProcess {
  pid: number;
  providerId: string;
  nativeSessionId: string;
  /** `<hostId>/<providerId>/<nativeSessionId>`. */
  address: string;
  title?: string;
  ageMs?: number;
  /** The Controller's own record says the process is running. */
  alive: boolean;
}

/** The service manager that restarts this Controller, and what it takes beyond the Controller exiting cleanly. */
export interface Supervisor {
  kind: 'launchd' | 'systemd' | 'windows';
  /** Windows has no manager that restarts a job that exits: a replacement is started that waits for this process to be gone. */
  relaunchAfterExit?(): Promise<void>;
}
