// One e2e flow id, one flow file. A flow's id is the prefix of its file name (`e14b-push.e2e.ts` is E14b): the gate selects
// flows by that prefix and modules.json names them by it. Two branches can each take the next free number under different
// file names and both merge cleanly, so the check runs on the merged tree: in `pnpm arch:check` (and so `pnpm verify`) and in
// `pnpm postmerge` on main.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

export const flowDirectory = 'packages/agent-e2e/flows';

/** The flow id of a flow file name, as modules.json writes it: `e14b-push.e2e.ts` is `E14b`; null for support files. */
export const flowIdOf = name => { const match = /^e(\d+[a-z]?)-[^/]*\.e2e\.ts$/.exec(name); return match && `E${match[1]}`; };

/**
 * The ids that already hold more than one file, each with exactly those files. E2 keeps the multi-line message in its own
 * file by design; E28's three files were taken on parallel branches before this check. The record only shrinks: a new file
 * under one of these ids fails like any other second file.
 */
export const SHARED_FLOW_IDS = {
  E2: ['e2-multiline-message.e2e.ts', 'e2-send-and-reply.e2e.ts'],
  E28: ['e28-sub-sessions.e2e.ts', 'e28-subagents.e2e.ts', 'e28-work-routine.e2e.ts'],
};

/**
 * The failures of the rule over the flow file names: an id held by two files, naming both, and a shared id whose files changed.
 * That modules.json names only ids with a file is a test of the gate (scripts/lib/release-gate.test.mjs).
 */
export function flowIdFailures({ flowFiles, shared = SHARED_FLOW_IDS }) {
  const filesById = new Map();
  for (const name of [...flowFiles].sort()) {
    const id = flowIdOf(name);
    if (id) filesById.set(id, [...(filesById.get(id) ?? []), name]);
  }
  const failures = [];
  for (const [id, files] of filesById) {
    const known = shared[id];
    if (known) {
      if (files.join() !== [...known].sort().join()) failures.push({ kind: 'flow-id', detail: `${id} is held by ${files.join(', ')}; only ${known.join(', ')} may share it. Give the new flow the next free id.` });
    } else if (files.length > 1) {
      failures.push({ kind: 'flow-id', detail: `${id} is held by two flow files: ${files.join(' and ')}. Give one of them the next free id.` });
    }
  }
  return failures;
}

/** The failures for the repository at `root`. */
export const repositoryFlowIdFailures = root => flowIdFailures({ flowFiles: readdirSync(join(root, flowDirectory)) });
