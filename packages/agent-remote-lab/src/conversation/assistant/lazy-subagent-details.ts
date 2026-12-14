// A native subagent's details open on the person's request, so their code is a chunk of its own that the first paint does not parse;
// the Workbench's idle preload loads it after the first rows.
import { lazySurface } from '@orchardworks/agent-client-web/react';
import type { SubagentDetails } from './SubagentDetails.js';

const subagentDetails = lazySurface<typeof SubagentDetails>(() => import('./SubagentDetails.js').then(module => module.SubagentDetails));

export const LazySubagentDetails = subagentDetails.Later;
export const preloadSubagentDetails = subagentDetails.preload;
