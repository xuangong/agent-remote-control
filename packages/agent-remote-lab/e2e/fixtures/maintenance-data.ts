// Host maintenance records for the component fixtures, typed by the public protocol so a change to a record fails the type check here.
// They mirror packages/agent-remote-protocol/src/fixtures/host-maintenance.v1.json, which the unit tests read; `maintenance-data.test.ts` fails when the two differ.
import type { DiagnosticsBundle, HostActionEntry, MachineStatus } from '@orchardworks/agent-remote-protocol';

export const status: MachineStatus = {
  "sampledAt": 1796300000000,
  "platform": "darwin",
  "cpus": 10,
  "load": [
    18.2,
    12.4,
    7.1
  ],
  "memory": {
    "total": 17179869184,
    "used": 16500000000,
    "free": 679869184
  },
  "swap": {
    "total": 4294967296,
    "used": 3000000000
  },
  "disks": [
    {
      "kind": "home",
      "total": 994662584320,
      "free": 412000000000
    },
    {
      "kind": "state",
      "total": 994662584320,
      "free": 412000000000
    }
  ],
  "uptime": 864000,
  "cpu": {
    "usage": 0.82,
    "basis": "current"
  },
  "controller": {
    "version": "0.3.30",
    "pid": 4242,
    "rss": 310000000,
    "startedAt": 1796290000000,
    "supervisor": "launchd"
  },
  "processes": [
    {
      "pid": 5151,
      "kind": "native",
      "providerId": "claude",
      "title": "Fix the build",
      "address": "local/claude/9f86d081-884c-4d65-9a10-3f2b6c8d1e44",
      "rss": 900000000,
      "cpu": 0.14,
      "ageMs": 3600000,
      "endable": true
    },
    {
      "pid": 4242,
      "kind": "controller",
      "rss": 310000000,
      "cpu": 0.01,
      "ageMs": 10000000,
      "endable": false
    }
  ],
  "more": 0,
  "programs": [
    { "key": "a3f9c2d10", "name": "Google Chrome", "count": 38, "relation": "other", "rss": 4200000000, "cpu": 0.31 },
    { "key": "a77b0e450", "name": "WindowServer", "count": 1, "relation": "other", "rss": 300000000, "cpu": 0.09 },
    { "key": "a0c5d8e20", "name": "node", "count": 3, "relation": "helper", "rss": 200000000, "cpu": 0.01 }
  ],
  "morePrograms": 61,
  "others": {
    "rss": 10590000000,
    "cpu": 0.26
  }
};
export const history: { entries: HostActionEntry[] } = {
  "entries": [
    {
      "id": "act-m1abc2de-7f3a",
      "action": "restart",
      "at": 1796300000000,
      "outcome": "completed",
      "note": { "code": "restart_back", "version": "0.3.30" }
    },
    {
      "id": "act-m1abc2df-7f3b",
      "action": "end_process",
      "at": 1796300100000,
      "outcome": "refused",
      "note": { "code": "end_not_owned", "pid": 77 }
    }
  ]
};
export const bundle: DiagnosticsBundle = {
  "filename": "host-diagnostics-20261204T101500Z.zip",
  "bytes": 22,
  "zipBase64": "UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==",
  "shortened": [
    "controller.log"
  ]
};
export const restartAccepted = {
  "operationId": "restart-op-0001",
  "supervisor": "launchd",
  "startedAt": 1796290000000
} as const;
export const lowMemoryStatus = (): MachineStatus => ({ ...status, memory: { total: 16_000_000_000, used: 15_200_000_000, free: 800_000_000 }, others: { ...status.others, rss: 9_290_000_000 } });
