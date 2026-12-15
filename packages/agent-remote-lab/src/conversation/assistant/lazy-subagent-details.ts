// A native subagent's details open on the person's request, so their code is a chunk of its own that the first paint does not parse;
// the Workbench's idle preload loads it after the first rows.
import { lazySurface } from '@orchardworks/agent-client-web/react';

const subagentDetails = lazySurface(() => import('./SubagentDetails.js'), module => module.SubagentDetails,
  { frame: props => props.surface === 'sheet' ? 'overlay' : 'inline' });

export const LazySubagentDetails = subagentDetails.Later;
export const preloadSubagentDetails = subagentDetails.preload;
