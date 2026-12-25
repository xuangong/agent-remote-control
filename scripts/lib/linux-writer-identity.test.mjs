import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkWriterInventory } from './linux-writer-identity.mjs';

const previous = '7539b390-ca11-41f8-8284-06e272bff503';
const current = '4cdb8bb5-08b6-4e20-809b-b80ad720da09';
const observed = {
  launcher: 21, controller: 22, children: [23], groups: [21, 23],
  linux: {
    uid: 1001, boot: previous,
    namespaces: { pid: 'pid:[4026531836]', user: 'user:[4026531837]', mnt: 'mnt:[4026531841]' },
    tasks: [{ pid: 21, group: 21, start: 17 }, { pid: 22, group: 21, start: 20 }, { pid: 23, group: 23, start: 23 }],
  },
};

test('the attested boot and enrolled account must own the entire prior writer inventory', () => {
  checkWriterInventory(observed, 1001, previous, current);
  assert.throws(() => checkWriterInventory(observed, 1001, previous, previous));
  assert.throws(() => checkWriterInventory(observed, 1001, current, previous));
  assert.throws(() => checkWriterInventory(observed, 1002, previous, current));
  for (const change of [
    w => delete w.linux, w => delete w.linux.boot,
    w => w.children.push(24), w => w.groups.push(24), w => w.groups.pop(),
    w => w.linux.tasks.pop(), w => w.linux.tasks.reverse(),
    w => w.linux.tasks[1].start = 0, w => w.linux.tasks[0].group = 1,
    w => w.linux.namespaces.pid = 'pid:[17]', w => delete w.linux.namespaces.mnt,
    w => w.linux.namespaces.user = 'user:[17]',
  ]) {
    const altered = structuredClone(observed);
    change(altered);
    assert.throws(() => checkWriterInventory(altered, 1001, previous, current));
  }
});
