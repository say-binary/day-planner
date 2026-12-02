import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, mergeStates } from '../js/store.js';

const memStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
// Two devices sharing one clock we advance manually.
function setup(start = '2026-12-02T09:00:00') {
  let t = new Date(start).getTime();
  const now = () => new Date(t);
  const tick = (ms = 1000) => { t += ms; };
  const setDay = (s) => { t = new Date(s).getTime(); };
  return { A: createStore(memStorage(), now), B: createStore(memStorage(), now), tick, setDay };
}
// Simulate a sync round: A pushes, B pulls+merges+pushes, A pulls.
function sync(A, B) {
  B.mergeRemote(JSON.parse(JSON.stringify(A.getState())));
  A.mergeRemote(JSON.parse(JSON.stringify(B.getState())));
}
const titles = (s, d) => s.getDay(d).tasks.map((t) => `${t.title}:${t.status}`).sort();

test('tasks added on two devices both survive', () => {
  const { A, B, tick } = setup();
  A.addTask('2026-12-02', { title: 'from phone' }); tick();
  B.addTask('2026-12-02', { title: 'from laptop' });
  sync(A, B);
  assert.deepEqual(titles(A, '2026-12-02'), ['from laptop:pending', 'from phone:pending']);
  assert.deepEqual(titles(B, '2026-12-02'), titles(A, '2026-12-02'));
});

test('newer edit wins', () => {
  const { A, B, tick } = setup();
  const t = A.addTask('2026-12-02', { title: 'x' }); sync(A, B); tick();
  A.updateTask(t.id, { comment: 'old note' }); tick();
  B.setStatus(t.id, 'done', 'done on laptop');
  sync(A, B);
  const got = A.getDay('2026-12-02').tasks[0];
  assert.equal(got.status, 'done');
  assert.equal(got.comment, 'done on laptop');
});

test('delete on one device removes it everywhere', () => {
  const { A, B, tick } = setup();
  const t = A.addTask('2026-12-02', { title: 'gone' }); sync(A, B); tick();
  B.deleteTask(t.id);
  sync(A, B);
  assert.equal(A.getDay('2026-12-02').tasks.length, 0);
  assert.equal(B.getDay('2026-12-02').tasks.length, 0);
});

test('both devices auto-closing the same day does not duplicate tasks', () => {
  const { A, B, setDay } = setup('2026-12-01T09:00:00');
  A.addTask('2026-12-01', { title: 'carry me' });
  sync(A, B);
  setDay('2026-12-02T08:00:00');
  A.rollover(); B.rollover(); // offline, each closes Dec 1 on its own
  sync(A, B);
  assert.deepEqual(titles(A, '2026-12-02'), ['carry me:pending']);
  assert.deepEqual(titles(A, '2026-12-01'), ['carry me:carried']);
  assert.equal(A.getDay('2026-12-02').tasks[0].carryCount, 1);
});

test('recurring instance generated on both devices is not duplicated', () => {
  const { A, B, tick } = setup();
  A.addRecurring({ title: 'Gym', freq: 'daily' });
  sync(A, B); tick();
  A.getDay('2026-12-03'); B.getDay('2026-12-03');
  sync(A, B);
  assert.deepEqual(titles(B, '2026-12-03'), ['Gym:pending']);
});

test('erase all data propagates instead of being resurrected by the other device', () => {
  const { A, B, tick } = setup();
  A.addTask('2026-12-02', { title: 'old' }); sync(A, B); tick();
  A.reset(); tick();
  A.addTask('2026-12-02', { title: 'fresh' });
  sync(A, B);
  assert.deepEqual(titles(B, '2026-12-02'), ['fresh:pending']);
});

test('merge handles a missing remote and legacy data without timestamps', () => {
  const legacy = { tasks: [{ id: 'a', title: 'old', date: '2026-11-01', status: 'done', order: 0 }], days: {}, recurring: [] };
  const m = mergeStates(legacy, null);
  assert.equal(m.tasks.length, 1);
  const m2 = mergeStates({ tasks: [], days: {}, recurring: [] }, legacy);
  assert.equal(m2.tasks.length, 1);
});
