import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, parseQuickAdd, addDays } from '../js/store.js';

function memStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
}
// A controllable clock.
function clock(start) {
  let d = new Date(start);
  return { now: () => new Date(d), set: (s) => { d = new Date(s); } };
}

test('add, complete, drop and stats ignore dropped tasks', () => {
  const c = clock('2026-11-30T09:00:00');
  const s = createStore(memStorage(), c.now);
  const a = s.addTask('2026-11-30', { title: 'A' });
  const b = s.addTask('2026-11-30', { title: 'B' });
  const x = s.addTask('2026-11-30', { title: 'X' });
  s.setStatus(a.id, 'done', 'went well');
  s.setStatus(x.id, 'dropped');
  const st = s.statsFor('2026-11-30');
  assert.equal(st.planned, 2);
  assert.equal(st.done, 1);
  assert.equal(st.dropped, 1);
  assert.equal(s.completed()[0].comment, 'went well');
  assert.ok(b);
});

test('closing a day carries pending tasks to tomorrow and keeps a record', () => {
  const c = clock('2026-11-30T21:00:00');
  const s = createStore(memStorage(), c.now);
  const a = s.addTask('2026-11-30', { title: 'A' });
  s.addTask('2026-11-30', { title: 'B' });
  s.setStatus(a.id, 'done');
  const res = s.closeDay('2026-11-30', 'ok day');
  assert.equal(res.target, '2026-12-01');
  assert.deepEqual(
    { planned: res.summary.planned, done: res.summary.done, carried: res.summary.carried },
    { planned: 2, done: 1, carried: 1 }
  );
  const next = s.getDay('2026-12-01').tasks;
  assert.equal(next.length, 1);
  assert.equal(next[0].title, 'B');
  assert.equal(next[0].carryCount, 1);
  const closed = s.getDay('2026-11-30');
  assert.equal(closed.closed, true);
  assert.equal(closed.reflection, 'ok day');
  assert.ok(closed.tasks.some((t) => t.status === 'carried' && t.title === 'B'));
  assert.throws(() => s.addTask('2026-11-30', { title: 'late' }));
});

test('rollover after several days away moves pending work straight to today', () => {
  const c = clock('2026-11-28T10:00:00');
  const s = createStore(memStorage(), c.now);
  s.addTask('2026-11-28', { title: 'old' });
  s.addTask('2026-11-29', { title: 'planned ahead' });
  c.set('2026-12-02T08:00:00');
  const closed = s.rollover();
  assert.deepEqual(closed.map((x) => x.date), ['2026-11-28', '2026-11-29']);
  const today = s.getDay('2026-12-02').tasks.map((t) => t.title).sort();
  assert.deepEqual(today, ['old', 'planned ahead']);
  // Days in between that had nothing are untouched.
  assert.equal(s.getDay('2026-11-30').tasks.length, 0);
});

test('completing a future task moves it to today', () => {
  const c = clock('2026-11-30T10:00:00');
  const s = createStore(memStorage(), c.now);
  const t = s.addTask('2026-12-05', { title: 'early bird' });
  s.setStatus(t.id, 'done');
  assert.equal(s.getDay('2026-11-30').tasks[0].title, 'early bird');
});

test('daily recurring tasks are generated and marked missed, not carried', () => {
  const c = clock('2026-11-30T07:00:00');
  const s = createStore(memStorage(), c.now);
  s.addRecurring({ title: 'Gym', freq: 'daily' });
  assert.equal(s.getDay('2026-11-30').tasks.length, 1);
  c.set('2026-12-01T07:00:00');
  s.rollover();
  const day1 = s.getDay('2026-12-01').tasks;
  assert.equal(day1.length, 1, 'only one Gym today, no carried duplicate');
  assert.equal(s.statsFor('2026-11-30').missed, 1);
});

test('weekly recurring only on chosen weekdays', () => {
  const c = clock('2026-11-30T07:00:00'); // Monday
  const s = createStore(memStorage(), c.now);
  s.addRecurring({ title: 'Review', freq: 'weekly', weekdays: [3] }); // Wednesday
  assert.equal(s.getDay('2026-11-30').tasks.length, 0);
  assert.equal(s.getDay('2026-12-02').tasks.length, 1);
});

test('streak counts consecutive qualifying days and skips empty days', () => {
  const c = clock('2026-11-26T10:00:00');
  const s = createStore(memStorage(), c.now);
  for (const d of ['2026-11-26', '2026-11-27', '2026-11-29']) {
    c.set(d + 'T10:00:00');
    const t = s.addTask(d, { title: 't' });
    s.setStatus(t.id, 'done');
    s.closeDay(d);
  }
  c.set('2026-11-30T10:00:00');
  assert.equal(s.streak(), 3);
});

test('monthly / yearly aggregates and success rate', () => {
  const c = clock('2026-11-30T10:00:00');
  const s = createStore(memStorage(), c.now);
  const a = s.addTask('2026-11-30', { title: 'a' });
  s.addTask('2026-11-30', { title: 'b' });
  s.setStatus(a.id, 'done');
  const nov = s.monthsOf(2026)[10];
  assert.equal(nov.done, 1);
  assert.equal(nov.rate, 0.5);
  assert.equal(s.years().at(-1).planned, 2);
});

test('quick add parsing', () => {
  const r = parseQuickAdd('Call bank tomorrow #work !', '2026-11-30', '2026-11-30');
  assert.deepEqual(r, { title: 'Call bank', date: addDays('2026-11-30', 1), tags: ['work'], priority: true });
});

test('export / import round-trip', () => {
  const c = clock('2026-11-30T10:00:00');
  const s1 = createStore(memStorage(), c.now);
  s1.addTask('2026-11-30', { title: 'keep me', tags: ['a'] });
  const json = s1.exportJSON();
  const s2 = createStore(memStorage(), c.now);
  s2.importJSON(json);
  assert.equal(s2.getDay('2026-11-30').tasks[0].title, 'keep me');
  assert.match(s1.exportCSV(), /keep me/);
});
