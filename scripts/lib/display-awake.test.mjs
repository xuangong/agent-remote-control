import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { keepDisplayAwake } from './display-awake.mjs';

function stubSpawn() {
  const calls = [];
  const spawn = (command, args, options) => {
    const child = Object.assign(new EventEmitter(), { unrefed: false, unref() { this.unrefed = true; } });
    calls.push({ command, args, options, child });
    return child;
  };
  return { calls, spawn };
}

test('on macOS a sleeping display is woken, and display and idle sleep are held for the life of the run', () => {
  const { calls, spawn } = stubSpawn();
  const child = keepDisplayAwake({ pid: 4242, platform: 'darwin', spawn });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'caffeinate');
  assert.deepEqual(calls[0].args, ['-d', '-i', '-u', '-w', '4242']);
  assert.equal(calls[0].options.stdio, 'ignore');
  assert.equal(child, calls[0].child);
  assert.equal(child.unrefed, true, 'the assertion never keeps the run alive');
});

test('elsewhere nothing is started', () => {
  for (const platform of ['linux', 'win32']) {
    const { calls, spawn } = stubSpawn();
    assert.equal(keepDisplayAwake({ pid: 1, platform, spawn }), undefined);
    assert.equal(calls.length, 0);
  }
});

test('a missing caffeinate does not stop the run', () => {
  const { calls, spawn } = stubSpawn();
  keepDisplayAwake({ pid: 7, platform: 'darwin', spawn });
  const write = process.stderr.write;
  let written = '';
  process.stderr.write = chunk => { written += chunk; return true; };
  try { calls[0].child.emit('error', new Error('spawn caffeinate ENOENT')); } finally { process.stderr.write = write; }
  assert.match(written, /display may sleep/);
});
