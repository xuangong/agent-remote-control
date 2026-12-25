import test from 'node:test';
import assert from 'node:assert/strict';
import { checkMaintenance, replaceMac } from './mac-replacement.mjs';

const inventory = { hostId: 'host-old', phase: 'open', generation: 0, fenced: false, seats: [], chains: [], ledger: [] };
const initial = { host: inventory.hostId, pid: 31 };
const verified = { host: 'host-new' };

function fixture() {
  let record;
  let command = true;
  const calls = [];
  const ports = {
    read: () => record,
    save: value => { calls.push(value.phase); record = structuredClone(value); },
    inspect: () => { calls.push('inspect'); return initial; },
    review: () => { calls.push('review'); return record; },
    cache: () => calls.push('cache'),
    verify: () => calls.push('verify'),
    confirmLoss: () => calls.push('consent'),
    uninstall: () => { calls.push('remove'); command = false; },
    empty: () => { assert.equal(command, false); calls.push('empty'); },
    confirmRecovery: () => calls.push('reviewed'),
    commandExists: () => command,
    install: () => { assert.equal(command, false); command = true; calls.push('install'); },
    installed: () => { assert.ok(command); calls.push('target'); },
    confirmPair: () => calls.push('online-consent'),
    pair: () => calls.push('enroll'),
    registered: () => { calls.push('registered'); return verified; },
  };
  return { calls, ports, run: mode => replaceMac(mode, ports) };
}

const fault = () => { throw new Error('interrupted'); };
test('default review never downloads, removes, starts or pairs', () => {
  const f = fixture();
  assert.deepEqual(f.run('check'), initial);
  assert.deepEqual(f.calls, ['inspect']);
  assert.throws(() => f.run('resume'));
  assert.throws(() => f.run('force'));
});

test('a replacement verifies before consent and rechecks before its single uninstall', () => {
  const f = fixture();
  assert.deepEqual(f.run('apply'), verified);
  assert.deepEqual(f.calls, ['inspect', 'cache', 'verify', 'consent', 'verify', 'inspect', 'uninstalling', 'remove',
    'empty', 'removed', 'verify', 'empty', 'installing', 'install', 'target', 'installed', 'target', 'online-consent',
    'target', 'pairing', 'enroll', 'registered', 'complete']);
  assert.throws(() => f.run('apply'));
  assert.deepEqual(f.run('resume'), verified);
  assert.deepEqual(f.calls.slice(-2), ['review', 'registered']);
});

test('maintenance ambiguity and protected pending bindings cannot be acknowledged away', () => {
  checkMaintenance(initial.host, inventory);
  for (const change of [{ hostId:'other-id' }, { phase:'drain' }, { phase:'fenced' }, { fenced:true }, { generation:6 },
    { seats:[{ held:false }] }, { chains:[{}] }, { ledger:[{}] }, { seats:null }, { revision:'pin' }, { approval:{} },
    { pendingUpdate:{version:'0.3.67'} }, { isolatedUpdate:{} }, { refusedUpdate:{} }, { newBlocker:true }]) {
    const view = { ...inventory, ...change };
    const copy = structuredClone(view);
    assert.throws(() => checkMaintenance(initial.host, view), /maintenance/);
    assert.deepEqual(view, copy);
  }
});

test('an unreadable release, declined consent, journal error or changed registration stops before removal', () => {
  for (const action of ['cache','verify','confirmLoss','save','changed','corrupt']) {
    const f = fixture();
    if (action === 'changed') f.ports.inspect = () => f.calls.includes('consent') ? { ...initial, pid:32 } : initial;
    else if (action === 'corrupt') f.ports.verify = () => { if (f.calls.includes('consent')) fault(); };
    else f.ports[action] = fault;
    assert.throws(() => f.run('apply'));
    assert.ok(!f.calls.includes('remove'));
  }
});

test('an uncertain removal can only continue from independently confirmed absence', () => {
  const f = fixture();
  f.ports.uninstall = fault;
  assert.throws(() => f.run('apply'));
  assert.equal(f.run('check').phase, 'uninstalling');
  assert.throws(() => f.run('resume'));
  assert.ok(!f.calls.includes('install'));
  const g = fixture();
  const remove = g.ports.uninstall;
  g.ports.uninstall = () => { remove(); fault(); };
  assert.throws(() => g.run('apply'));
  assert.deepEqual(g.run('resume'), verified);
  assert.equal(g.calls.filter(x => x === 'remove').length, 1);
});

test('an interrupted publication is verified before deciding whether to install again', () => {
  for (const published of [false,true]) {
    const f = fixture();
    const install = f.ports.install;
    f.ports.install = () => { if (published) install(); fault(); };
    assert.throws(() => f.run('apply'));
    f.ports.install = install;
    assert.deepEqual(f.run('resume'), verified);
    for (const action of ['remove','install','enroll']) assert.equal(f.calls.filter(x => x === action).length, 1);
  }
});

test('refused pairing leaves the verified runtime and an uncertain invitation can only be observed', () => {
  const f = fixture();
  f.ports.confirmPair = fault;
  assert.throws(() => f.run('apply'));
  assert.equal(f.run('check').phase, 'installed');
  f.ports.confirmPair = () => {};
  f.ports.pair = () => { f.calls.push('sent'); fault(); };
  assert.throws(() => f.run('resume'));
  assert.equal(f.run('check').phase, 'pairing');
  f.ports.registered = fault;
  assert.throws(() => f.run('resume'));
  f.ports.registered = () => verified;
  assert.deepEqual(f.run('resume'), verified);
  assert.equal(f.calls.filter(x => x === 'sent').length, 1);
});

const key = n => n.toString(16).padStart(64, '0');
const seat = (n, fields = {}) => ({
  key:key(n), creation:'ready', activity:'idle', held:false, waiting:false, background:0, runningRoutines:[],
  routineReceipts:[], routineReviews:[], queued:[], unresolved:[], ...fields,
});
const installation = 'a'.repeat(64);
function inspectSeats(seats) {
  const revision = '2665e0eb0b77c5f0004239a3bc93febf0a6ac82a';
  const view = { ...inventory, generation:6, revision, seats,
    completedUpdate:{ installation, version:'0.3.66', revision, operation:{ id:'previous-install', requestedAt:1 } },
    pendingUpdate:{ installation, version:'0.3.67', revision:'51c093529481d750064ed492051c4589663a3739',
      operation:{ id:'unknown-request', requestedAt:3 } } };
  return checkMaintenance(initial.host, view, installation);
}

test('idle abandoned seats, queued work and settled cleanup retain all evidence for owner review', () => {
  const rows = [seat(1, {creation:'abandoned'}), seat(1, {queued:['private-id']}),
    seat(2, {routineReceipts:[{stage:'cleanup',chain:'private-chain',messageId:'private-message'}]})];
  const before = structuredClone(rows);
  const result = inspectSeats(rows);
  assert.deepEqual(result.all,{rows:3,keys:2});
  assert.deepEqual(result.retained,{rows:2,keys:2});
  assert.deepEqual(result.queued,{rows:1,keys:1});
  assert.equal(result.review.rows,0);
  assert.deepEqual(rows,before);
  assert.doesNotMatch(JSON.stringify(result),/private/);
});

test('a retained or duplicate seat does not excuse unknown effects, holds or active work', () => {
  for (const change of [{activity:'busy'}, {activity:'unknown'}, {creation:'unknown'}, {creation:'reserved'}, {held:true},
    {unresolved:['dispatch']}, {unresolved:null}, {queued:[null]}, {waiting:true}, {task:'working'}, {goal:'active'},
    {background:1}, {runningRoutines:['one']}, {routineReviews:[{}]}, {routineReceipts:[{stage:'start'}]},
    {routineReceipts:[{stage:'terminal'}]}, {routineReceipts:[{stage:'cleanup'}]}]) {
    const row = seat(1,{creation:'abandoned', ...change});
    for (const rows of [[row,seat(1)], [seat(1),row]]) assert.throws(() => inspectSeats(rows), /Team/);
  }
});

test('an aggregate-shaped sample reports rows and keys separately without disclosing member data', () => {
  // Synthetic overlap. Aggregate observations cannot reconstruct individual members.
  const rows = Array.from({length:296}, (_,i) => seat(i % 200));
  for (let i=0; i<79; i++) rows.push(seat(i%11,{activity:'busy', ...(i===0 ? {task:'working'} : {})}));
  for (let i=0; i<6; i++) rows.push(seat(i<2 ? 10 : 9+i, {activity:'unknown', creation:i<2 ? 'unknown' : 'ready'}));
  for (let i=0; i<20; i++) rows.push(seat(14+i%12,{unresolved:['private-message']}));
  assert.throws(() => inspectSeats(rows), error => {
    assert.doesNotMatch(error.message,/private-message|[a-f0-9]{64}/);
    const counts = JSON.parse(error.message.slice(error.message.indexOf('{'),error.message.lastIndexOf('}')+1));
    assert.deepEqual(counts.all,{rows:401,keys:200});
    assert.deepEqual(counts.review,{rows:105,keys:26});
    assert.deepEqual(counts.busy,{rows:79,keys:11});
    assert.deepEqual(counts.unknownActivity,{rows:6,keys:5});
    assert.deepEqual(counts.uncertainCreation,{rows:2,keys:1});
    assert.deepEqual(counts.working,{rows:1,keys:1});
    assert.deepEqual(counts.unresolved,{rows:20,keys:12});
    return true;
  });
});
