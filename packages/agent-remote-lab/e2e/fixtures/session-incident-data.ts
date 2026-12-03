// Session incident records for the component fixtures, typed by the public protocol so a change to the record fails the type check here.
// They mirror packages/agent-remote-protocol/src/fixtures/session-incident.v1.json, which the unit tests read.
import type { RelayRequestLeg, SessionIncident, SessionIncidentStats, SessionIncidentSummary } from '@orchardworks/agent-remote-protocol';

export const incident: SessionIncident = {
  "version": 1,
  "id": "inc-m1abc2de-7f3a",
  "trigger": "hang",
  "capturedAt": 1796300000000,
  "requestId": "req-7c1f2a9e-0b3d-4e55-9a10-3f2b6c8d1e44",
  "operation": "session_attach",
  "code": "native_unresponsive",
  "sessionRef": "9f86d081884c7d65",
  "providerId": "claude",
  "repeats": 0,
  "stoppedAt": "start",
  "totalMs": 20010,
  "stages": [
    {
      "name": "release_wait",
      "startedAtMs": 0,
      "durationMs": 12,
      "outcome": "ok"
    },
    {
      "name": "close",
      "startedAtMs": 12,
      "durationMs": 40,
      "outcome": "ok"
    },
    {
      "name": "start",
      "startedAtMs": 52,
      "durationMs": 19958,
      "outcome": "pending"
    }
  ],
  "timeline": [
    {
      "atMs": 0,
      "event": "host_request_started"
    },
    {
      "atMs": 20010,
      "event": "watchdog_hang"
    }
  ],
  "pendingWaits": [
    {
      "label": "resume",
      "sessionRef": "9f86d081884c7d65",
      "startedAtMs": 52,
      "ageMs": 19958,
      "deadlineMs": 15000,
      "overdue": true
    }
  ],
  "session": {
    "ownership": {
      "kind": "controller",
      "generation": "a1b2c3d4"
    },
    "handoff": "none",
    "releasing": false,
    "startBackoff": false,
    "pendingInteractionIds": []
  },
  "nativeProcess": {
    "alive": true,
    "pid": 4242,
    "ageMs": 19900,
    "children": [
      {
        "pid": 4250,
        "command": "node"
      }
    ]
  },
  "otherWriters": [
    {
      "pid": 3100,
      "ageMs": 600000,
      "command": "claude"
    }
  ],
  "uplinkDisconnects": [
    {
      "at": 1796299000000,
      "reason": "heartbeat_timeout"
    }
  ],
  "extensions": {
    "added": [
      "arc_tasks"
    ],
    "removed": [],
    "changed": []
  },
  "controller": {
    "version": "0.3.26"
  },
  "provider": {
    "path": "/usr/local/bin/claude",
    "version": "2.1.0"
  },
  "machine": {
    "loadAverage": [
      2.5,
      2.1,
      1.9
    ],
    "freeMemoryRatio": 0.18,
    "controllerRssBytes": 180000000
  }
};
export const summary: SessionIncidentSummary = {
  "id": "inc-m1abc2de-7f3a",
  "trigger": "hang",
  "capturedAt": 1796300000000,
  "code": "native_unresponsive",
  "requestId": "req-7c1f2a9e-0b3d-4e55-9a10-3f2b6c8d1e44",
  "sessionRef": "9f86d081884c7d65",
  "providerId": "claude",
  "stoppedAt": "start",
  "repeats": 0
};
export const stats: SessionIncidentStats = {
  "windowMs": 86400000,
  "opens": 257,
  "succeeded": 188,
  "successRate": 0.73,
  "p95Ms": 15100,
  "hangs": 125,
  "topCodes": [
    {
      "code": "native_unresponsive",
      "count": 37
    },
    {
      "code": "session_attach_failed",
      "count": 18
    }
  ]
};
export const leg: RelayRequestLeg = {
  "requestId": "req-7c1f2a9e-0b3d-4e55-9a10-3f2b6c8d1e44",
  "hostId": "host-1",
  "kind": "attach",
  "startedAt": 1796299980000,
  "outcome": "timeout",
  "events": [
    {
      "atMs": 0,
      "event": "rpc_sent"
    },
    {
      "atMs": 30000,
      "event": "rpc_timeout",
      "code": "session_attach_timeout"
    }
  ]
};
