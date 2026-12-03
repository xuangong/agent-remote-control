import { describe, expect, it } from 'vitest';
import { AgentRuntimeError } from '@orchardworks/agent-provider-sdk';
import { sessionErrorWords } from '@orchardworks/agent-remote-protocol';
import { createStages } from '../observability/stages.js';
import { failureResponse, openFailureCode } from './requests.js';

const attach = { method: 'POST', path: '/remote/attach' };
/** Fails `error` inside the named stage, as the attachment does, and answers it the way the control route does. */
async function answered(stage: string, error: Error) {
  const stages = createStages(() => 0);
  await stages.run(stage, () => { throw error; }).catch(() => undefined);
  return failureResponse(error, attach).result;
}
const spawn = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT', syscall: 'spawn claude' });

describe('precise open failure codes (O8)', () => {
  it.each([
    ['release_wait', new Error('x'), 'release_timeout'],
    ['close', new Error('x'), 'close_timeout'],
    ['owner', new Error('x'), 'native_owner_busy'],
    ['register', new Error('x'), 'relay_register_failed'],
    ['start', spawn, 'process_spawn_failed'],
    ['open', Object.assign(new Error('x'), { code: 'EACCES' }), 'process_spawn_failed'],
    ['start', new Error('refused the resume'), 'resume_rejected'],
    ['open', new Error('x'), 'resume_rejected'],
    ['ready', new Error('x'), 'session_attach_failed'],
  ])('a generic failure in %s answers %s', async (stage, error, code) => {
    const result = await answered(stage, error);
    expect(result.status).toBe(503);
    expect(JSON.parse(result.body)).toEqual({ error: sessionErrorWords(code)!.en, code });
  });
  it('keeps session_attach_failed for a failure that passed through no stage, and never prints the error text', () => {
    const result = failureResponse(new Error('SECRET native text'), attach).result;
    expect(JSON.parse(result.body).code).toBe('session_attach_failed');
    expect(result.body).not.toContain('SECRET');
    expect(openFailureCode(undefined, new Error('x'))).toBe('session_attach_failed');
  });
  it('keeps the typed codes a stage failure already has', async () => {
    const stages = createStages(() => 0);
    const typed = new AgentRuntimeError('native_unresponsive', 'late');
    await stages.run('open', () => { throw typed; }).catch(() => undefined);
    // Only the generic answer is chosen by stage; a typed error is answered as before.
    expect(JSON.parse(failureResponse(typed, attach).result.body).code).toBe('native_unresponsive');
  });
});
