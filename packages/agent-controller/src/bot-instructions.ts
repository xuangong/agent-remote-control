/** The standing instructions every bot gets; kept in the protocol, which the Relay frames them with too. */
export { BOT_INSTRUCTIONS_VERSION, botInstructions, coreInstructions } from '@orchardworks/agent-remote-protocol';

/** A coordination-only runtime keeps role tools available. Older threads can lack run_work. */
export const executionInstructions = 'Answer new messages first. For a build, test, development task or extended investigation use run_work when available. Give the goal, constraints, acceptance evidence and a unique work_id. Reuse it only to retry that request. Otherwise use create_sub_session. Never restart work already underway.';
