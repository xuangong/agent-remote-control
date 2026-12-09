# A chief sets its staff bot's mission
Module: `agent-relay-core/src/bot-calls.ts` (`updateMission`), `agent-controller/src/bot-tools.ts` (`update_mission`) and `team.ts` (`availableDelivery`, steer input); `agent-remote-protocol/src/team.ts` (`TeamInbox.missions`).

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 1 | 0 | 1 | 0 |

- C1. A chief's `update_mission` for a bot below it in its chief line saves the mission, appends a version (who, why, mission, guidance) to that bot's inbox (`inbox.missions`, latest 5), and queues the whole standing text in the bot's inbox as steer input. The Controller gives that input to the bot's session inside its running turn where the session takes steered input, and the turn's next step reads it; it starts no second turn. (Tests: controller `task-worker.test.ts` > "gives a staff bot the mission its chief set inside its running turn"; flow E39.)

E2E: `packages/agent-e2e/flows/e39-chief-sets-mission.e2e.ts` (E39).
