import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFenceEvents, checkServiceUid, checkWriterUid, linuxWriterFence } from './linux-writer-fence.mjs';

test('an empty subtree must also be frozen against service restart', async () => {
  checkFenceEvents('populated 0\nfrozen 1\n');
  for (const text of ['populated 1\nfrozen 1', 'populated 0\nfrozen 0', 'populated 0', 'populated 0\npopulated 1\nfrozen 1'])
    assert.throws(() => checkFenceEvents(text));
  for (const group of [true, '../other.slice', '/tmp/example.slice', 'example.service'])
    await assert.rejects(linuxWriterFence(group));
});

test('real, effective, saved and filesystem service identities all block sealing', () => {
  checkWriterUid('Uid: 0 0 0 0\n', 1001);
  for (const ids of ['1001 0 0 0', '0 1001 0 0', '0 0 1001 0', '0 0 0 1001', '0 0 0'])
    assert.throws(() => checkWriterUid('Uid: ' + ids + '\n', 1001));
});

test('only the enrolled service identity may run both restart processes', () => {
  checkServiceUid('Uid: 1001 1001 1001 1001\n', 1001);
  for (const ids of ['0 1001 1001 1001', '1001 0 1001 1001', '1001 1001 0 1001', '1001 1001 1001 0', '1001 1001'])
    assert.throws(() => checkServiceUid('Uid: ' + ids + '\n', 1001));
  assert.throws(() => checkServiceUid('Uid: 0 0 0 0\n', 0));
});
