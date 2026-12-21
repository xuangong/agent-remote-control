/** The owner script consumes the Controller maintenance response directly. */
declare module '*scripts/team-owner-observation.mjs' {
  export function localObservation(local: ReturnType<import('@orchardworks/agent-remote-controller/succession-host-testing').TeamRuntime['maintenanceStatus']>): {
    members: string[];
    isolated: string[];
    progress: string;
  };
}
