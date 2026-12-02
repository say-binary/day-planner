// Data + business logic. No DOM access here, so it can be unit-tested in Node
// and later swapped to a server-backed storage adapter without touching the UI.

export const STORAGE_KEY = 'dayplanner.v1';
const SCHEMA_VERSION = 1;

// ---------- date helpers (local time, 'YYYY-MM-DD') ----------
export function toDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
export function parseDateStr(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(s, n) {
  const d = parseDateStr(s);
  d.setDate(d.getDate() + n);
  return toDateStr(d);
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function emptyState() {
  return {
    version: SCHEMA_VERSION,
    tasks: [],
    days: {},
    recurring: [],
    settings: { streakThreshold: 0.8, updatedAt: '' },
    deleted: {}, // id -> ISO time of deletion (tombstones, so deletes sync)
    resetAt: '', // everything last changed before this was wiped (erase / restore)
  };
}

// ---------- sync merge ----------
// Combine two copies of the state (e.g. this device + the cloud). Every task,
// recurring rule, day and the settings carry `updatedAt`; the newer copy wins.
// Deletions win over edits made before them. Pure function: inputs untouched.
export function mergeStates(a, b) {
  if (!b) return a;
  if (!a) return b;
  const newer = (x, y) => ((y?.updatedAt || '') > (x?.updatedAt || '') ? y : x);
  const resetAt = [a.resetAt || '', b.resetAt || ''].sort().pop();
  const deleted = { ...(a.deleted || {}) };
  for (const [id, ts] of Object.entries(b.deleted || {})) if (!deleted[id] || ts > deleted[id]) deleted[id] = ts;
  const alive = (x) => (x.updatedAt || '') >= resetAt && !(deleted[x.id] && deleted[x.id] >= (x.updatedAt || ''));

  const byId = (xs, ys, combine = (w) => w) => {
    const m = new Map();
    for (const x of xs || []) m.set(x.id, x);
    for (const y of ys || []) {
      const x = m.get(y.id);
      m.set(y.id, x ? combine(newer(x, y), x, y) : y);
    }
    return [...m.values()].filter(alive);
  };
  const tasks = byId(a.tasks, b.tasks);
  // A recurring rule keeps the union of days it already generated, so neither
  // device re-creates an instance the other one already made (or deleted).
  const recurring = byId(a.recurring, b.recurring, (w, x, y) => ({
    ...w, generated: [...new Set([...(x.generated || []), ...(y.generated || [])])],
  }));
  const days = {};
  for (const k of new Set([...Object.keys(a.days || {}), ...Object.keys(b.days || {})])) {
    const d = newer(a.days?.[k], b.days?.[k]) || a.days?.[k] || b.days?.[k];
    if ((d.updatedAt || '') >= resetAt) days[k] = d;
  }
  const settings = newer(a.settings, b.settings) || a.settings;
  return { ...a, version: SCHEMA_VERSION, tasks, recurring, days, settings, deleted, resetAt };
}

// Quick-add parser: "Call bank tomorrow #work !" ->
// { title: 'Call bank', date: <tomorrow>, tags: ['work'], priority: true }
export function parseQuickAdd(text, baseDate, today) {
  let date = baseDate;
  let priority = false;
  const tags = [];
  const words = text.trim().split(/\s+/).filter(Boolean);
  const kept = [];
  for (const w of words) {
    const lw = w.toLowerCase();
    if (lw === '!' || lw === '!!') { priority = true; continue; }
    if (/^#[\p{L}\p{N}_-]+$/u.test(w)) { tags.push(w.slice(1).toLowerCase()); continue; }
    if (lw === 'today') { date = today; continue; }
    if (lw === 'tomorrow' || lw === 'tmrw') { date = addDays(today, 1); continue; }
    kept.push(w);
  }
  // If nothing but keywords was typed, keep the raw text as the title.
  const title = kept.join(' ') || text.trim();
  return { title, date, tags, priority };
}

export function createStore(storage, nowFn = () => new Date()) {
  let state = load();
  const listeners = [];
  const stamp = () => nowFn().toISOString();
  const touch = (o) => { if (o) o.updatedAt = stamp(); return o; };

  function load() {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return emptyState();
      const s = JSON.parse(raw);
      return normalize(s);
    } catch {
      return emptyState();
    }
  }
  function normalize(s) {
    return { ...emptyState(), ...s, settings: { ...emptyState().settings, ...(s.settings || {}) } };
  }
  // `silent` skips change listeners (used when the change came from sync itself).
  function save(silent = false) {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (!silent) listeners.forEach((fn) => fn());
  }

  const today = () => toDateStr(nowFn());
  const isClosed = (date) => !!state.days[date]?.closed;
  const dayMeta = (date) => (state.days[date] ||= { closed: false, updatedAt: '' });

  function tasksOn(date) {
    return state.tasks.filter((t) => t.date === date).sort((a, b) => a.order - b.order);
  }
  function nextOrder(date) {
    const ts = tasksOn(date);
    return ts.length ? Math.max(...ts.map((t) => t.order)) + 1 : 0;
  }
  function getTask(id) {
    return state.tasks.find((t) => t.id === id);
  }
  function assertOpen(date) {
    if (isClosed(date)) throw new Error('That day is closed.');
  }

  // First open day on/after max(date+1, today) — where unfinished work lands.
  function carryTarget(date) {
    let target = addDays(date, 1);
    const t = today();
    if (target < t) target = t;
    while (isClosed(target)) target = addDays(target, 1);
    return target;
  }

  // ---------- recurring ----------
  function recurrenceMatches(r, date) {
    if (!r.active || date < r.startDate) return false;
    const d = parseDateStr(date);
    if (r.freq === 'daily') return true;
    if (r.freq === 'weekly') return (r.weekdays || []).includes(d.getDay());
    if (r.freq === 'monthly') {
      const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      return d.getDate() === Math.min(r.monthDay || 1, last);
    }
    return false;
  }

  // Create recurring task instances for an open day that is today or later.
  function ensureRecurring(date) {
    if (date < today() || isClosed(date)) return false;
    let changed = false;
    for (const r of state.recurring) {
      r.generated ||= [];
      if (r.generated.includes(date) || !recurrenceMatches(r, date)) continue;
      r.generated.push(date);
      // Deterministic id: two devices generating the same instance won't duplicate it.
      state.tasks.push(newTask(date, { title: r.title, tags: r.tags, priority: r.priority }, r.id, `r_${r.id}_${date}`));
      changed = true;
    }
    return changed;
  }

  function newTask(date, { title, tags = [], priority = false, comment = '' }, recurringId = null, id = uid()) {
    const t = {
      id,
      title: title.trim(),
      date,
      originDate: date,
      status: 'pending', // pending | done | dropped | missed
      comment,
      tags,
      priority,
      order: nextOrder(date),
      carryCount: 0,
      createdAt: stamp(),
      updatedAt: stamp(),
      completedAt: null,
      recurringId,
      dueAt: null, // reserved for V2 deadlines
    };
    return t;
  }

  // ---------- day closing ----------
  function summarize(date) {
    const ts = tasksOn(date);
    const c = { planned: 0, done: 0, dropped: 0, carried: 0, missed: 0, pending: 0 };
    for (const t of ts) {
      if (t.status === 'dropped') { c.dropped++; continue; }
      c.planned++;
      if (t.status === 'done') c.done++;
      else if (t.status === 'missed') c.missed++;
      else c.pending++;
    }
    return c;
  }

  function closeDayInternal(date, reflection = '') {
    if (isClosed(date)) return null;
    const target = carryTarget(date);
    const summary = summarize(date);
    summary.carried = summary.pending;
    delete summary.pending;

    for (const t of tasksOn(date)) {
      if (t.status !== 'pending') continue;
      const rec = t.recurringId && state.recurring.find((r) => r.id === t.recurringId);
      if (rec && rec.freq === 'daily') {
        // A daily habit isn't carried (tomorrow has its own copy) — it's missed.
        t.status = 'missed';
        touch(t);
        summary.carried--;
        summary.missed++;
        continue;
      }
      // Leave a record on the closed day, move the live task forward.
      // Leave a record on the closed day (deterministic id so syncing devices agree).
      state.tasks.push({ ...t, id: `${t.id}~${date}`, status: 'carried', carriedTo: target, updatedAt: stamp() });
      t.date = target;
      t.carryCount += 1;
      t.order = nextOrder(target);
      touch(t);
    }
    const meta = dayMeta(date);
    meta.closed = true;
    meta.closedAt = nowFn().toISOString();
    meta.reflection = reflection;
    meta.summary = summary;
    touch(meta);
    return { date, target, summary };
  }

  // Close every past day that is still open (catch-up after the app was not opened).
  function rollover() {
    const t = today();
    const openPast = [...new Set(state.tasks.map((x) => x.date))]
      .filter((d) => d < t && !isClosed(d))
      .sort();
    const closed = openPast.map((d) => closeDayInternal(d, '')).filter(Boolean);
    const gen = ensureRecurring(t);
    if (closed.length || gen) save();
    return closed;
  }

  // ---------- stats ----------
  function statsFor(date) {
    const meta = state.days[date];
    if (meta?.closed && meta.summary) return { ...meta.summary, closed: true };
    const s = summarize(date);
    return { planned: s.planned, done: s.done, dropped: s.dropped, carried: 0, missed: s.missed, closed: false };
  }

  function allDates() {
    const set = new Set(state.tasks.map((t) => t.date));
    Object.keys(state.days).forEach((d) => set.add(d));
    return [...set].sort();
  }

  function aggregate(filterFn) {
    const tot = { planned: 0, done: 0, dropped: 0, carried: 0, missed: 0, days: 0 };
    for (const d of allDates()) {
      if (d > today() || !filterFn(d)) continue;
      const s = statsFor(d);
      if (!s.planned && !s.dropped) continue;
      tot.planned += s.planned; tot.done += s.done; tot.dropped += s.dropped;
      tot.carried += s.carried; tot.missed += s.missed; tot.days++;
    }
    tot.rate = tot.planned ? tot.done / tot.planned : null;
    return tot;
  }

  // Consecutive days (most recent first) at or above the threshold. Days with
  // nothing planned are neutral. Today counts only once it already qualifies.
  function streak() {
    const th = state.settings.streakThreshold;
    let n = 0;
    let d = today();
    const first = allDates()[0];
    if (!first) return 0;
    const todayStats = statsFor(d);
    if (!(todayStats.planned && todayStats.done / todayStats.planned >= th)) d = addDays(d, -1);
    while (d >= first) {
      const s = statsFor(d);
      if (s.planned) {
        if (s.done / s.planned >= th) n++;
        else break;
      }
      d = addDays(d, -1);
    }
    return n;
  }

  // ---------- public API ----------
  const api = {
    today,
    isClosed,
    rollover,
    getState: () => state,

    getDay(date) {
      if (ensureRecurring(date)) save();
      const meta = state.days[date] || { closed: false };
      return { date, closed: !!meta.closed, reflection: meta.reflection || '', closedAt: meta.closedAt, tasks: tasksOn(date) };
    },

    addTask(date, fields) {
      assertOpen(date);
      if (!fields.title?.trim()) throw new Error('Task needs a title.');
      const t = newTask(date, fields);
      state.tasks.push(t);
      save();
      return t;
    },

    updateTask(id, patch) {
      const t = getTask(id);
      if (!t) return;
      assertOpen(t.date);
      const allowed = ['title', 'comment', 'tags', 'priority'];
      for (const k of allowed) if (k in patch) t[k] = patch[k];
      if (typeof t.title === 'string') t.title = t.title.trim() || t.title;
      touch(t);
      save();
      return t;
    },

    setStatus(id, status, comment) {
      const t = getTask(id);
      if (!t) return;
      assertOpen(t.date);
      t.status = status;
      if (comment !== undefined) t.comment = comment;
      if (status === 'done') {
        t.completedAt = nowFn().toISOString();
        // Doing a future task today means it was done today.
        if (t.date > today()) { t.date = today(); t.order = nextOrder(today()); }
      } else {
        t.completedAt = null;
      }
      touch(t);
      save();
      return t;
    },

    moveTask(id, newDate) {
      const t = getTask(id);
      if (!t) return;
      assertOpen(t.date);
      assertOpen(newDate);
      if (newDate < today()) throw new Error("Can't move a task into the past.");
      t.date = newDate;
      t.order = nextOrder(newDate);
      touch(t);
      save();
      return t;
    },

    deleteTask(id) {
      const t = getTask(id);
      if (!t) return;
      // Completed tasks may be removed from the archive even after the day closed.
      if (t.status !== 'done') assertOpen(t.date);
      state.tasks = state.tasks.filter((x) => x.id !== id);
      state.deleted[id] = stamp();
      save();
    },

    reorder(date, orderedIds) {
      assertOpen(date);
      orderedIds.forEach((id, i) => {
        const t = getTask(id);
        if (t && t.date === date && t.order !== i) { t.order = i; touch(t); }
      });
      save();
    },

    closeDay(date, reflection = '') {
      if (date > today()) throw new Error("You can't close a future day.");
      // Close any earlier open days first so carry-over stays in order.
      const earlier = [...new Set(state.tasks.map((x) => x.date))].filter((d) => d < date && !isClosed(d)).sort();
      earlier.forEach((d) => closeDayInternal(d, ''));
      const res = closeDayInternal(date, reflection);
      save();
      return res;
    },

    setReflection(date, text) {
      touch(Object.assign(dayMeta(date), { reflection: text }));
      save();
    },

    previewClose(date) {
      const s = summarize(date);
      return { ...s, target: carryTarget(date) };
    },

    completed({ q = '', from = '', to = '', tag = '' } = {}) {
      const ql = q.trim().toLowerCase();
      return state.tasks
        .filter((t) => t.status === 'done')
        .filter((t) => !ql || t.title.toLowerCase().includes(ql) || (t.comment || '').toLowerCase().includes(ql))
        .filter((t) => !from || t.date >= from)
        .filter((t) => !to || t.date <= to)
        .filter((t) => !tag || (t.tags || []).includes(tag))
        .sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''));
    },

    allTags() {
      const set = new Set();
      state.tasks.forEach((t) => (t.tags || []).forEach((x) => set.add(x)));
      return [...set].sort();
    },

    // ---- analytics ----
    statsFor,
    streak,
    aggregate,
    dayRange(days) {
      const out = [];
      for (let i = days - 1; i >= 0; i--) {
        const d = addDays(today(), -i);
        out.push({ key: d, ...statsFor(d) });
      }
      return out;
    },
    monthsOf(year) {
      const out = [];
      for (let m = 1; m <= 12; m++) {
        const prefix = `${year}-${String(m).padStart(2, '0')}`;
        out.push({ key: prefix, ...aggregate((d) => d.startsWith(prefix)) });
      }
      return out;
    },
    years() {
      const ds = allDates();
      const nowY = Number(today().slice(0, 4));
      const firstY = ds.length ? Math.min(Number(ds[0].slice(0, 4)), nowY) : nowY;
      const out = [];
      for (let y = firstY; y <= nowY; y++) out.push({ key: String(y), ...aggregate((d) => d.startsWith(String(y))) });
      return out;
    },
    mostPostponed(limit = 5) {
      return state.tasks
        .filter((t) => t.status === 'pending' && t.carryCount > 0)
        .sort((a, b) => b.carryCount - a.carryCount)
        .slice(0, limit);
    },
    tagBreakdown(filterFn = () => true) {
      const map = {};
      for (const t of state.tasks) {
        // Counted per day like the overall rate: a carried-over day counts as planned-but-not-done.
        if (t.date > today() || !filterFn(t.date) || t.status === 'dropped') continue;
        for (const tag of t.tags?.length ? t.tags : ['untagged']) {
          map[tag] ||= { tag, planned: 0, done: 0 };
          map[tag].planned++;
          if (t.status === 'done') map[tag].done++;
        }
      }
      return Object.values(map).sort((a, b) => b.planned - a.planned);
    },

    // ---- recurring ----
    addRecurring({ title, freq, weekdays = [], monthDay = 1, tags = [], priority = false }) {
      if (!title?.trim()) throw new Error('Recurring task needs a title.');
      const r = { id: uid(), title: title.trim(), freq, weekdays, monthDay, tags, priority, startDate: today(), active: true, generated: [], updatedAt: stamp() };
      state.recurring.push(r);
      ensureRecurring(today());
      save();
      return r;
    },
    toggleRecurring(id) {
      const r = state.recurring.find((x) => x.id === id);
      if (r) { r.active = !r.active; touch(r); save(); }
    },
    deleteRecurring(id) {
      state.recurring = state.recurring.filter((x) => x.id !== id);
      state.deleted[id] = stamp();
      save();
    },

    // ---- settings / data ----
    setSetting(k, v) { state.settings[k] = v; touch(state.settings); save(); },
    exportJSON() { return JSON.stringify(state, null, 2); },
    exportCSV() {
      const cols = ['date', 'title', 'status', 'comment', 'tags', 'priority', 'carryCount', 'originDate', 'completedAt'];
      const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const rows = state.tasks
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order)
        .map((t) => cols.map((c) => esc(c === 'tags' ? (t.tags || []).join(' ') : t[c])).join(','));
      return [cols.join(','), ...rows].join('\n');
    },
    importJSON(text) {
      const s = JSON.parse(text);
      if (!s || !Array.isArray(s.tasks) || typeof s.days !== 'object') throw new Error('Not a valid backup file.');
      // A restore replaces everything, on every synced device too.
      const now = stamp();
      state = normalize(s);
      state.resetAt = now;
      state.deleted = {};
      state.tasks.forEach((t) => (t.updatedAt = now));
      state.recurring.forEach((r) => (r.updatedAt = now));
      Object.values(state.days).forEach((d) => (d.updatedAt = now));
      state.settings.updatedAt = now;
      save();
    },
    reset() { state = emptyState(); state.resetAt = stamp(); save(); },

    // ---- sync hooks ----
    onChange(fn) { listeners.push(fn); },
    // Merge a remote copy in. Returns true if anything local changed.
    mergeRemote(remote) {
      const before = JSON.stringify(state);
      state = normalize(mergeStates(state, remote));
      const changed = JSON.stringify(state) !== before;
      if (changed) save(true);
      return changed;
    },
  };
  return api;
}
