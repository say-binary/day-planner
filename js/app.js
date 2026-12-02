import { createStore, parseQuickAdd, addDays, parseDateStr, toDateStr } from './store.js';
import * as sync from './sync.js';

const store = createStore(window.localStorage);
const $view = document.getElementById('view');
const $sheet = document.getElementById('sheet');
const $toast = document.getElementById('toast');

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (r) => (r == null ? '—' : `${Math.round(r * 100)}%`);
const fmtLong = (d) => parseDateStr(d).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
const fmtShort = (d) => parseDateStr(d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const fmtFull = (d) => parseDateStr(d).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const monthName = (key) => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1).toLocaleDateString(undefined, { month: 'short' });
const parseTags = (s) => [...new Set(String(s || '').split(/[\s,]+/).map((x) => x.replace(/^#/, '').toLowerCase()).filter(Boolean))];

function relLabel(date) {
  const t = store.today();
  if (date === t) return 'Today';
  if (date === addDays(t, 1)) return 'Tomorrow';
  if (date === addDays(t, -1)) return 'Yesterday';
  const diff = Math.round((parseDateStr(date) - parseDateStr(t)) / 86400000);
  return diff > 0 ? `In ${diff} days` : `${-diff} days ago`;
}

const ICON = {
  check: '<svg viewBox="0 0 24 24"><path d="m5 12 4.5 4.5L19 7"/></svg>',
  left: '<svg viewBox="0 0 24 24"><path d="m15 5-7 7 7 7"/></svg>',
  right: '<svg viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg>',
  cal: '<svg viewBox="0 0 24 24"><path d="M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z"/></svg>',
  dots: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
};

let toastTimer;
function toast(msg, action) {
  clearTimeout(toastTimer);
  $toast.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  $toast.hidden = false;
  if (action) $toast.querySelector('button').onclick = () => { $toast.hidden = true; action.run(); };
  toastTimer = setTimeout(() => ($toast.hidden = true), action ? 5000 : 2600);
}

function safely(fn) {
  try { fn(); } catch (e) { toast(e.message || 'Something went wrong'); }
}

function openSheet(html, onMount) {
  $sheet.innerHTML = `<div class="sheet-inner">${html}</div>`;
  $sheet.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => $sheet.close()));
  if (!$sheet.open) $sheet.showModal();
  onMount?.($sheet);
}
// Click on the backdrop closes the sheet.
$sheet.addEventListener('click', (e) => { if (e.target === $sheet) $sheet.close(); });

const sheetHead = (title) => `
  <div class="sheet-head"><h2 id="sheet-title">${esc(title)}</h2>
  <button class="btn icon ghost" data-close aria-label="Close">${ICON.x}</button></div>`;

// ---------- routing ----------
function route() {
  const [, name = 'day', arg] = location.hash.replace(/^#/, '').split('/');
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === name));
  if (name === 'completed') renderCompleted();
  else if (name === 'stats') renderStats();
  else if (name === 'settings') renderSettings();
  else renderDay(/^\d{4}-\d{2}-\d{2}$/.test(arg || '') ? arg : store.today());
}
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });
const currentDay = () => {
  const m = location.hash.match(/^#\/day\/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : store.today();
};
const goDay = (d) => { location.hash = d === store.today() ? '#/day' : `#/day/${d}`; };

// =====================================================================
// DAY VIEW
// =====================================================================
function taskRow(t, closed) {
  const tags = (t.tags || []).map((g) => `<span class="chip">#${esc(g)}</span>`).join('');
  const carry = t.carryCount > 0 && t.status !== 'carried'
    ? `<span class="chip ${t.carryCount >= 5 ? 'warn' : ''}" title="Carried over ${t.carryCount} time(s)">↻ ${t.carryCount}×</span>` : '';
  const statusChip = t.status === 'dropped' ? '<span class="chip">Dropped</span>'
    : t.status === 'missed' ? '<span class="chip danger">Missed</span>'
    : t.status === 'carried' ? `<span class="chip accent">Moved to ${esc(fmtShort(t.carriedTo))}</span>`
    : '';
  const isOpenRow = !closed && (t.status === 'pending' || t.status === 'done');
  const left = isOpenRow
    ? `<button class="tick" data-act="toggle" aria-label="${t.status === 'done' ? 'Mark not done' : 'Mark done'}">${ICON.check}</button>`
    : `<span class="status-ico" aria-hidden="true">${{ done: '✓', dropped: '–', missed: '✕', carried: '→' }[t.status] || '•'}</span>`;
  return `
  <li class="task ${t.status}" data-id="${t.id}" ${!closed && t.status === 'pending' ? 'draggable="true"' : ''}>
    ${left}
    <div class="body" ${closed ? '' : 'data-act="edit" role="button" tabindex="0"'}>
      <div class="t">${t.priority ? '<span class="star" title="Priority">★</span>' : ''}${esc(t.title)}</div>
      <div class="meta">${statusChip}${carry}${tags}</div>
      ${t.comment ? `<div class="note">${esc(t.comment)}</div>` : ''}
    </div>
    ${closed ? '' : `<button class="btn icon ghost more" data-act="edit" aria-label="Task options">${ICON.dots}</button>`}
  </li>`;
}

function renderDay(date) {
  const day = store.getDay(date);
  const today = store.today();
  const isFuture = date > today;
  const pending = day.tasks.filter((t) => t.status === 'pending');
  const done = day.tasks.filter((t) => t.status === 'done');
  const other = day.tasks.filter((t) => ['dropped', 'missed', 'carried'].includes(t.status));
  const st = store.statsFor(date);
  const rate = st.planned ? st.done / st.planned : 0;
  const streak = store.streak();

  const progress = `
    <div class="card progress">
      <div class="nums">
        <span class="big">${st.done}<span class="muted" style="font-weight:500"> / ${st.planned}</span></span>
        <span class="muted">${st.planned ? `${Math.round(rate * 100)}% done` : 'Nothing planned yet'}</span>
        <span class="spacer"></span>
        ${date === today && streak ? `<span class="chip good" title="Days in a row at or above your target">🔥 ${streak}-day streak</span>` : ''}
      </div>
      <div class="bar" role="progressbar" aria-valuenow="${Math.round(rate * 100)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${rate * 100}%"></i></div>
    </div>`;

  const closedBanner = day.closed ? `
    <div class="banner good">
      <span class="ico">🔒</span>
      <div><strong>Day closed</strong> — ${st.done} of ${st.planned} done${st.carried ? `, ${st.carried} carried over` : ''}${st.missed ? `, ${st.missed} missed` : ''}.
        ${day.reflection ? `<p>“${esc(day.reflection)}”</p>` : ''}
        ${date >= addDays(today, -1) ? `<p><a href="#/day/${addDays(date, 1) === today ? '' : addDays(date, 1)}" data-go="${addDays(date, 1)}">Plan ${esc(relLabel(addDays(date, 1)).toLowerCase())} →</a></p>` : ''}
      </div>
    </div>` : '';

  const addForm = day.closed ? '' : `
    <form class="add-form" id="add-form" autocomplete="off">
      <input class="input" id="add-input" placeholder="Add a task…" aria-label="New task" maxlength="300" />
      <button class="btn primary" type="submit">Add</button>
    </form>
    <div class="hint">Tip: “Call bank tomorrow #work !” — <b>tomorrow</b> sets the day, <b>#tag</b> adds a tag, <b>!</b> marks priority.</div>`;

  const list = (title, arr) => arr.length ? `<div class="section-label">${title} · ${arr.length}</div><ul class="tasks">${arr.map((t) => taskRow(t, day.closed)).join('')}</ul>` : '';
  const empty = !day.tasks.length ? `<div class="empty"><div class="ico">🗒️</div>${day.closed ? 'No tasks were planned this day.' : isFuture ? 'Nothing planned yet for this day.' : 'A fresh day. Add your first task above.'}</div>` : '';

  const canClose = !day.closed && !isFuture && day.tasks.length > 0;

  $view.innerHTML = `
    <section class="stack ${day.closed ? 'closed-day' : ''}">
      <div class="day-head">
        <button class="btn icon" data-go="${addDays(date, -1)}" aria-label="Previous day">${ICON.left}</button>
        <div class="title">
          <h1>${esc(fmtLong(date))}</h1>
          <div class="sub">${esc(relLabel(date))}${date !== today ? ` · <a href="#/day">Back to today</a>` : ''}</div>
        </div>
        <button class="btn icon" data-go="${addDays(date, 1)}" aria-label="Next day">${ICON.right}</button>
        <label class="btn icon date-pick" aria-label="Pick a date">${ICON.cal}<input type="date" id="date-pick" value="${date}" /></label>
      </div>
      ${closedBanner}
      ${day.closed ? '' : progress}
      ${addForm}
      <div>
        ${list('To do', pending)}
        ${list('Done', done)}
        ${other.length ? `<details class="fold" ${day.closed ? 'open' : ''}><summary class="section-label">Dropped / moved · ${other.length}</summary><ul class="tasks">${other.map((t) => taskRow(t, day.closed)).join('')}</ul></details>` : ''}
        ${empty}
      </div>
      ${canClose ? `<div class="close-bar"><button class="btn" id="close-day">🔒 Close ${date === today ? 'today' : 'this day'}</button></div>` : ''}
    </section>`;

  // events
  $view.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); goDay(b.dataset.go); }));
  $view.querySelector('#date-pick').addEventListener('change', (e) => e.target.value && goDay(e.target.value));

  const form = $view.querySelector('#add-form');
  if (form) {
    const input = form.querySelector('input');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!input.value.trim()) return;
      safely(() => {
        const p = parseQuickAdd(input.value, date, today);
        store.addTask(p.date, p);
        input.value = '';
        if (p.date !== date) toast(`Added to ${relLabel(p.date).toLowerCase()}`, { label: 'View', run: () => goDay(p.date) });
        renderDay(date);
        $view.querySelector('#add-input')?.focus();
      });
    });
  }

  $view.querySelectorAll('.task').forEach((li) => {
    const id = li.dataset.id;
    li.querySelectorAll('[data-act="edit"]').forEach((el) => {
      el.addEventListener('click', () => openTaskSheet(id));
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTaskSheet(id); } });
    });
    li.querySelector('[data-act="toggle"]')?.addEventListener('click', () => {
      const t = store.getState().tasks.find((x) => x.id === id);
      safely(() => {
        if (t.status === 'done') { store.setStatus(id, 'pending'); renderDay(date); return; }
        store.setStatus(id, 'done');
        renderDay(date);
        toast('Nice — task done ✓', { label: 'Add note', run: () => openTaskSheet(id, true) });
      });
    });
  });

  $view.querySelector('#close-day')?.addEventListener('click', () => openCloseSheet(date));
  enableDrag(date);
}

// Desktop drag-to-reorder for pending tasks (on phones, use Move up/down in the task sheet).
function enableDrag(date) {
  const list = $view.querySelector('.tasks');
  if (!list) return;
  let dragId = null;
  list.addEventListener('dragstart', (e) => {
    const li = e.target.closest('.task'); if (!li) return;
    dragId = li.dataset.id; li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });
  list.addEventListener('dragend', () => { list.querySelectorAll('.task').forEach((x) => x.classList.remove('dragging', 'drop-above')); });
  list.addEventListener('dragover', (e) => {
    const li = e.target.closest('.task.pending'); if (!li || !dragId) return;
    e.preventDefault();
    list.querySelectorAll('.drop-above').forEach((x) => x.classList.remove('drop-above'));
    li.classList.add('drop-above');
  });
  list.addEventListener('drop', (e) => {
    const li = e.target.closest('.task.pending'); if (!li || !dragId) return;
    e.preventDefault();
    const ids = [...list.querySelectorAll('.task.pending')].map((x) => x.dataset.id).filter((x) => x !== dragId);
    ids.splice(ids.indexOf(li.dataset.id), 0, dragId);
    safely(() => { store.reorder(date, ids); renderDay(date); });
    dragId = null;
  });
}

function openTaskSheet(id, focusNote = false) {
  const t = store.getState().tasks.find((x) => x.id === id);
  if (!t) return;
  const date = t.date;
  const pendings = store.getDay(date).tasks.filter((x) => x.status === 'pending');
  const idx = pendings.findIndex((x) => x.id === id);
  const today = store.today();
  const tomorrow = addDays(today, 1);

  openSheet(`
    ${sheetHead('Edit task')}
    ${t.carryCount >= 5 && t.status === 'pending' ? `<div class="banner" style="background:var(--warn-soft);margin-bottom:14px"><span class="ico">⚠️</span><div><strong>Postponed ${t.carryCount} times.</strong><p>Maybe break it into smaller steps, schedule it for a specific day, or drop it.</p></div></div>` : ''}
    <form id="edit-form" class="stack">
      <label class="field"><span>Task</span><input class="input" name="title" value="${esc(t.title)}" required maxlength="300" /></label>
      <label class="field"><span>Note / comment</span><textarea class="textarea" name="comment" placeholder="How did it go? Anything to remember?">${esc(t.comment)}</textarea></label>
      <label class="field"><span>Tags (space or comma separated)</span><input class="input" name="tags" value="${esc((t.tags || []).join(' '))}" placeholder="work health" /></label>
      <label class="check"><input type="checkbox" name="priority" ${t.priority ? 'checked' : ''} /> ★ Priority</label>
      <div class="row"><span class="spacer"></span><button class="btn primary" type="submit">Save</button></div>
    </form>
    <hr />
    <div class="stack">
      ${t.status === 'pending' ? `
      <div>
        <div class="section-label" style="margin-top:0">Move</div>
        <div class="actions">
          ${date !== today && date >= today ? `<button class="btn small" data-move="${today}">Today</button>` : ''}
          ${date !== tomorrow ? `<button class="btn small" data-move="${tomorrow}">Tomorrow</button>` : ''}
          <label class="btn small date-pick">Pick a date…<input type="date" id="move-date" min="${today}" /></label>
          ${pendings.length > 1 ? `
            <button class="btn small" data-order="-1" ${idx <= 0 ? 'disabled' : ''}>↑ Up</button>
            <button class="btn small" data-order="1" ${idx >= pendings.length - 1 ? 'disabled' : ''}>↓ Down</button>` : ''}
        </div>
      </div>` : ''}
      <div class="actions">
        ${t.status === 'pending' ? `<button class="btn small" data-status="done">✓ Mark done</button><button class="btn small" data-status="dropped">– Drop</button>` : ''}
        ${t.status === 'done' ? `<button class="btn small" data-status="pending">↺ Mark not done</button>` : ''}
        ${t.status === 'dropped' ? `<button class="btn small" data-status="pending">↺ Restore</button>` : ''}
        <span class="spacer"></span>
        <button class="btn small danger" id="del">Delete</button>
      </div>
      <div class="muted" style="font-size:12px">Created ${esc(new Date(t.createdAt).toLocaleString())}${t.originDate !== t.date ? ` · originally planned for ${esc(fmtShort(t.originDate))}` : ''}${t.carryCount ? ` · carried over ${t.carryCount}×` : ''}</div>
    </div>
  `, (root) => {
    const f = root.querySelector('#edit-form');
    const saveForm = () => store.updateTask(id, {
      title: f.title.value, comment: f.comment.value.trim(), tags: parseTags(f.tags.value), priority: f.priority.checked,
    });
    f.addEventListener('submit', (e) => { e.preventDefault(); safely(() => { saveForm(); $sheet.close(); route(); }); });
    if (focusNote) f.comment.focus();

    const after = (msg) => { $sheet.close(); route(); if (msg) toast(msg); };
    root.querySelectorAll('[data-move]').forEach((b) => (b.onclick = () => safely(() => { saveForm(); store.moveTask(id, b.dataset.move); after(`Moved to ${relLabel(b.dataset.move).toLowerCase()}`); })));
    root.querySelector('#move-date')?.addEventListener('change', (e) => {
      const d = e.target.value; if (!d) return;
      safely(() => { saveForm(); store.moveTask(id, d); after(`Moved to ${fmtShort(d)}`); });
    });
    root.querySelectorAll('[data-order]').forEach((b) => (b.onclick = () => safely(() => {
      const ids = pendings.map((x) => x.id);
      const j = idx + Number(b.dataset.order);
      [ids[idx], ids[j]] = [ids[j], ids[idx]];
      store.reorder(date, ids);
      $sheet.close(); route(); openTaskSheet(id);
    })));
    root.querySelectorAll('[data-status]').forEach((b) => (b.onclick = () => safely(() => {
      saveForm();
      store.setStatus(id, b.dataset.status);
      after({ done: 'Task done ✓', dropped: 'Task dropped — it won’t count against you', pending: 'Task back on your list' }[b.dataset.status]);
    })));
    root.querySelector('#del').onclick = () => {
      if (!confirm(`Delete “${t.title}”? This can’t be undone.`)) return;
      safely(() => { store.deleteTask(id); after('Task deleted'); });
    };
  });
}

function openCloseSheet(date) {
  const p = store.previewClose(date);
  const unfinished = p.pending;
  openSheet(`
    ${sheetHead(date === store.today() ? 'Close today' : `Close ${fmtShort(date)}`)}
    <div class="stack">
      <div class="kpis" style="grid-template-columns:repeat(3,1fr)">
        <div class="card kpi"><div class="label">Done</div><div class="value">${p.done}</div></div>
        <div class="card kpi"><div class="label">Unfinished</div><div class="value">${unfinished}</div></div>
        <div class="card kpi"><div class="label">Success</div><div class="value">${pct(p.planned ? p.done / p.planned : null)}</div></div>
      </div>
      ${unfinished ? `<p class="muted" style="margin:0">${unfinished} unfinished task${unfinished > 1 ? 's' : ''} will move to <b>${esc(fmtLong(p.target))}</b>. Daily habits that weren’t done are marked missed instead.</p>` : `<p class="muted" style="margin:0">Everything’s settled. 🎉</p>`}
      <label class="field"><span>One-line reflection (optional)</span><textarea class="textarea" id="reflection" placeholder="How was the day?"></textarea></label>
      <div class="row"><span class="spacer"></span><button class="btn" data-close>Cancel</button><button class="btn primary" id="do-close">Close day</button></div>
    </div>`, (root) => {
    root.querySelector('#do-close').onclick = () => safely(() => {
      const r = store.closeDay(date, root.querySelector('#reflection').value.trim());
      $sheet.close();
      route();
      toast(r.summary.carried ? `Day closed · ${r.summary.carried} moved to ${relLabel(r.target).toLowerCase()}` : 'Day closed');
    });
  });
}

// =====================================================================
// COMPLETED
// =====================================================================
const completedFilters = { q: '', from: '', to: '', tag: '' };
function renderCompleted() {
  const tags = store.allTags();
  $view.innerHTML = `
    <section class="stack">
      <h1>Completed</h1>
      <div class="filters">
        <input class="input full" id="f-q" type="search" placeholder="Search tasks and notes…" value="${esc(completedFilters.q)}" aria-label="Search" />
        <label class="field"><span>From</span><input class="input" id="f-from" type="date" value="${completedFilters.from}" /></label>
        <label class="field"><span>To</span><input class="input" id="f-to" type="date" value="${completedFilters.to}" /></label>
        <label class="field"><span>Tag</span><select class="select" id="f-tag"><option value="">All tags</option>${tags.map((g) => `<option ${g === completedFilters.tag ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></label>
      </div>
      <div id="completed-list"></div>
    </section>`;
  const draw = () => {
    const items = store.completed(completedFilters);
    const el = $view.querySelector('#completed-list');
    if (!items.length) { el.innerHTML = `<div class="empty"><div class="ico">✅</div>${store.completed().length ? 'No completed tasks match these filters.' : 'Completed tasks will collect here.'}</div>`; return; }
    const groups = {};
    for (const t of items) (groups[t.date] ||= []).push(t);
    el.innerHTML = `<div class="muted" style="font-size:13px">${items.length} task${items.length > 1 ? 's' : ''}</div>` +
      Object.keys(groups).sort().reverse().map((d) => `
        <div class="group-date">${esc(fmtFull(d))}</div>
        <ul class="tasks">${groups[d].map((t) => `
          <li class="task done" data-id="${t.id}">
            <span class="status-ico" style="color:var(--good)">✓</span>
            <div class="body" style="cursor:default">
              <div class="t" style="text-decoration:none;color:var(--text)">${t.priority ? '<span class="star">★</span>' : ''}${esc(t.title)}</div>
              <div class="meta">${t.carryCount ? `<span class="chip">↻ ${t.carryCount}× carried</span>` : ''}${t.originDate !== t.date ? `<span class="chip">planned ${esc(fmtShort(t.originDate))}</span>` : ''}${(t.tags || []).map((g) => `<span class="chip">#${esc(g)}</span>`).join('')}</div>
              ${t.comment ? `<div class="note">${esc(t.comment)}</div>` : ''}
            </div>
            <button class="btn icon ghost more" data-del aria-label="Delete from archive">${ICON.x}</button>
          </li>`).join('')}</ul>`).join('');
    el.querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => {
      const id = b.closest('.task').dataset.id;
      if (!confirm('Remove this task from your completed history? This can’t be undone.')) return;
      safely(() => { store.deleteTask(id); draw(); });
    }));
  };
  const bind = (sel, key, ev = 'input') => $view.querySelector(sel).addEventListener(ev, (e) => { completedFilters[key] = e.target.value; draw(); });
  bind('#f-q', 'q'); bind('#f-from', 'from', 'change'); bind('#f-to', 'to', 'change'); bind('#f-tag', 'tag', 'change');
  draw();
}

// =====================================================================
// ANALYTICS
// =====================================================================
const statsState = { mode: 'days', year: null };
function renderStats() {
  const today = store.today();
  const years = store.years();
  statsState.year ||= today.slice(0, 4);
  let series; let total; let caption;
  if (statsState.mode === 'days') {
    series = store.dayRange(30).map((s) => ({ ...s, label: String(Number(s.key.slice(8))), title: fmtFull(s.key), rate: s.planned ? s.done / s.planned : null }));
    const from = addDays(today, -29);
    total = store.aggregate((d) => d >= from);
    caption = 'Last 30 days';
  } else if (statsState.mode === 'months') {
    series = store.monthsOf(statsState.year).map((s) => ({ ...s, label: monthName(s.key), title: `${monthName(s.key)} ${statsState.year}` }));
    total = store.aggregate((d) => d.startsWith(statsState.year));
    caption = statsState.year;
  } else {
    series = years.map((s) => ({ ...s, label: s.key, title: s.key }));
    total = store.aggregate(() => true);
    caption = 'All time';
  }
  const todayStats = store.statsFor(today);
  const postponed = store.mostPostponed();
  const tagFilter = statsState.mode === 'days' ? ((d) => d >= addDays(today, -29)) : statsState.mode === 'months' ? ((d) => d.startsWith(statsState.year)) : () => true;
  const tags = store.tagBreakdown(tagFilter);
  const hasData = years.some((y) => y.planned || y.dropped);

  $view.innerHTML = `
    <section class="stack">
      <div class="row wrap">
        <h1>Analytics</h1><span class="spacer"></span>
        <div class="seg" role="tablist">
          ${[['days', 'Days'], ['months', 'Months'], ['years', 'Years']].map(([k, l]) => `<button role="tab" aria-selected="${statsState.mode === k}" class="${statsState.mode === k ? 'on' : ''}" data-mode="${k}">${l}</button>`).join('')}
        </div>
      </div>
      ${statsState.mode === 'months' ? `<div class="row"><label class="field" style="width:140px"><span>Year</span><select class="select" id="year">${years.map((y) => `<option ${y.key === statsState.year ? 'selected' : ''}>${y.key}</option>`).join('')}</select></label></div>` : ''}
      ${!hasData ? `<div class="card empty"><div class="ico">📊</div>Your stats appear here once you start planning and completing tasks.</div>` : ''}
      <div class="kpis">
        <div class="card kpi"><div class="label">Completed</div><div class="value">${total.done}</div><div class="sub">${esc(caption)}</div></div>
        <div class="card kpi"><div class="label">Success rate</div><div class="value">${pct(total.rate)}</div><div class="sub">done ÷ planned, dropped excluded</div></div>
        <div class="card kpi"><div class="label">Current streak</div><div class="value">${store.streak()}</div><div class="sub">days ≥ ${Math.round(store.getState().settings.streakThreshold * 100)}% done</div></div>
        <div class="card kpi"><div class="label">Planned</div><div class="value">${total.planned}</div><div class="sub">over ${total.days} active day${total.days === 1 ? '' : 's'}</div></div>
        <div class="card kpi"><div class="label">Carried over</div><div class="value">${total.carried}</div><div class="sub">${total.missed ? `${total.missed} habits missed` : 'moved to a later day'}</div></div>
        <div class="card kpi"><div class="label">Today</div><div class="value">${todayStats.done}/${todayStats.planned}</div><div class="sub">${pct(todayStats.planned ? todayStats.done / todayStats.planned : null)} so far</div></div>
      </div>
      <div class="card">
        <div class="row"><h2>Tasks completed</h2><span class="spacer"></span><span class="muted" style="font-size:13px">${esc(caption)}</span></div>
        <div class="chart-wrap" id="chart" style="margin-top:12px"></div>
        <details class="fold" style="margin-top:10px"><summary class="muted" style="font-size:13px">Show as table</summary>
          <table class="data" style="margin-top:8px"><thead><tr><th>${statsState.mode === 'days' ? 'Day' : statsState.mode === 'months' ? 'Month' : 'Year'}</th><th>Planned</th><th>Done</th><th>Carried</th><th>Dropped</th><th>Success</th></tr></thead>
          <tbody>${series.slice().reverse().map((s) => `<tr><td>${esc(s.title)}</td><td>${s.planned}</td><td>${s.done}</td><td>${s.carried}</td><td>${s.dropped}</td><td>${pct(s.planned ? s.done / s.planned : null)}</td></tr>`).join('')}</tbody></table>
        </details>
      </div>
      <div class="card">
        <h2>By tag</h2>
        ${tags.length ? `<ul class="list-plain" style="margin-top:6px">${tags.map((g) => `<li><span class="grow">#${esc(g.tag)}</span><span class="muted" style="font-size:13px">${g.done}/${g.planned}</span><span class="mini-bar"><i style="width:${(g.done / g.planned) * 100}%"></i></span><span style="width:40px;text-align:right;font-variant-numeric:tabular-nums">${pct(g.done / g.planned)}</span></li>`).join('')}</ul>` : '<p class="muted">Add #tags to tasks to see a breakdown.</p>'}
      </div>
      <div class="card">
        <h2>Most postponed</h2>
        ${postponed.length ? `<ul class="list-plain" style="margin-top:6px">${postponed.map((t) => `<li><span class="grow">${esc(t.title)}</span><span class="chip ${t.carryCount >= 5 ? 'warn' : ''}">↻ ${t.carryCount}×</span></li>`).join('')}</ul>` : '<p class="muted">Nothing is being put off. 👏</p>'}
      </div>
    </section>`;

  $view.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => { statsState.mode = b.dataset.mode; renderStats(); }));
  $view.querySelector('#year')?.addEventListener('change', (e) => { statsState.year = e.target.value; renderStats(); });
  drawBarChart($view.querySelector('#chart'), series);
}

// Single-series column chart (no legend needed); hover/tap tooltip per column.
function drawBarChart(el, series) {
  const W = Math.max(280, el.clientWidth || 600);
  const H = 190, padL = 28, padR = 6, padT = 10, padB = 24;
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const max = Math.max(1, ...series.map((s) => s.done));
  // Round tick step (1, 2, 5, 10, 20, 50, …) giving at most ~4 gridlines.
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((v) => v >= raw) || 10 * mag;
  const top = Math.ceil(max / step) * step;
  const slot = innerW / series.length;
  const bw = Math.min(24, Math.max(4, slot - 4));
  const y = (v) => padT + innerH - (v / top) * innerH;
  const labelEvery = Math.ceil(series.length / Math.floor(innerW / 34));

  let grid = '';
  for (let v = 0; v <= top; v += step) grid += `<line x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}"/><text x="${padL - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;

  const bars = series.map((s, i) => {
    const x = padL + i * slot + (slot - bw) / 2;
    const h = (s.done / top) * innerH;
    const r = Math.min(4, h, bw / 2);
    const base = padT + innerH;
    // Rounded top, square base.
    const path = h > 0 ? `M${x},${base} V${base - h + r} Q${x},${base - h} ${x + r},${base - h} H${x + bw - r} Q${x + bw},${base - h} ${x + bw},${base - h + r} V${base} Z` : '';
    const last = series.length - 1;
    const showLbl = i === last || (i % labelEvery === 0 && last - i >= labelEvery);
    const lbl = showLbl ?`<text x="${padL + i * slot + slot / 2}" y="${H - 6}" text-anchor="middle">${esc(s.label)}</text>` : '';
    return `${path ? `<path class="barm" d="${path}"/>` : ''}<rect class="slot" data-i="${i}" x="${padL + i * slot}" y="${padT}" width="${slot}" height="${innerH}" tabindex="0" aria-label="${esc(s.title)}: ${s.done} completed of ${s.planned}"/>${lbl}`;
  }).join('');

  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Tasks completed per period">
    <g class="grid axis">${grid}</g><g class="axis">${bars}</g></svg><div class="tip" hidden></div>`;

  const tip = el.querySelector('.tip');
  const show = (rect) => {
    el.querySelectorAll('.slot.hot').forEach((x) => x.classList.remove('hot'));
    rect.classList.add('hot');
    const s = series[Number(rect.dataset.i)];
    const rate = s.planned ? s.done / s.planned : null;
    tip.innerHTML = `<b>${esc(s.title)}</b>
      <div class="r"><span>Completed</span><span>${s.done}</span></div>
      <div class="r"><span>Planned</span><span>${s.planned}</span></div>
      <div class="r"><span>Success</span><span>${pct(rate)}</span></div>
      ${s.carried ? `<div class="r"><span>Carried over</span><span>${s.carried}</span></div>` : ''}
      ${s.dropped ? `<div class="r"><span>Dropped</span><span>${s.dropped}</span></div>` : ''}`;
    const cx = padL + Number(rect.dataset.i) * slot + slot / 2;
    const scale = el.clientWidth / W;
    const left = Math.min(Math.max(cx * scale, 70), el.clientWidth - 70);
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(y(s.done) * scale, 40)}px`;
    tip.hidden = false;
  };
  el.querySelectorAll('.slot').forEach((r) => {
    r.addEventListener('pointerenter', () => show(r));
    r.addEventListener('click', () => show(r));
    r.addEventListener('focus', () => show(r));
  });
  el.addEventListener('pointerleave', () => { tip.hidden = true; el.querySelectorAll('.slot.hot').forEach((x) => x.classList.remove('hot')); });
}
let resizeT;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (location.hash.startsWith('#/stats')) renderStats(); }, 150); });

// =====================================================================
// SETTINGS
// =====================================================================
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function describeRec(r) {
  if (r.freq === 'daily') return 'Every day';
  if (r.freq === 'weekly') return `Every ${r.weekdays.slice().sort().map((d) => WEEKDAYS[d]).join(', ') || '—'}`;
  return `Monthly on day ${r.monthDay}`;
}
function renderSettings() {
  const st = store.getState();
  $view.innerHTML = `
    <section class="stack">
      <h1>Settings</h1>
      <div class="card stack" id="sync-card"></div>
      <div class="card stack">
        <h2>Recurring tasks</h2>
        <p class="muted" style="margin:6px 0 0;font-size:14px">These are added to your day automatically. Unfinished daily ones are marked “missed” instead of piling up.</p>
        ${st.recurring.length ? `<ul class="list-plain">${st.recurring.map((r) => `
          <li data-id="${r.id}">
            <div class="grow"><div style="font-weight:550;${r.active ? '' : 'color:var(--text-3)'}">${r.priority ? '★ ' : ''}${esc(r.title)}</div>
              <div class="muted" style="font-size:13px">${esc(describeRec(r))}${r.tags.length ? ' · ' + r.tags.map((g) => '#' + esc(g)).join(' ') : ''}${r.active ? '' : ' · paused'}</div></div>
            <button class="btn small" data-toggle>${r.active ? 'Pause' : 'Resume'}</button>
            <button class="btn small danger" data-del>Delete</button>
          </li>`).join('')}</ul>` : ''}
        <form id="rec-form" class="stack" style="border-top:1px solid var(--border);padding-top:14px">
          <label class="field"><span>New recurring task</span><input class="input" name="title" placeholder="e.g. Gym, Read 20 pages, Pay rent" required maxlength="200" /></label>
          <div class="row wrap">
            <label class="field" style="width:150px"><span>Repeats</span>
              <select class="select" name="freq"><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
            <label class="field" style="flex:1;min-width:150px"><span>Tags</span><input class="input" name="tags" placeholder="health" /></label>
          </div>
          <div id="rec-weekly" hidden><div class="weekday-pick">${WEEKDAYS.map((d, i) => `<label><input type="checkbox" name="wd" value="${i}" ${i === new Date().getDay() ? 'checked' : ''}/><span>${d}</span></label>`).join('')}</div></div>
          <label id="rec-monthly" class="field" style="width:150px" hidden><span>Day of month</span><input class="input" type="number" name="monthDay" min="1" max="31" value="1" /></label>
          <div class="row"><label class="check"><input type="checkbox" name="priority" /> ★ Priority</label><span class="spacer"></span><button class="btn primary" type="submit">Add recurring</button></div>
        </form>
      </div>

      <div class="card stack">
        <h2>Streak target</h2>
        <label class="field" style="max-width:260px"><span>A day counts toward your streak when at least</span>
          <select class="select" id="threshold">${[0.5, 0.6, 0.7, 0.8, 0.9, 1].map((v) => `<option value="${v}" ${v === st.settings.streakThreshold ? 'selected' : ''}>${v * 100}% of tasks are done</option>`).join('')}</select></label>
      </div>

      <div class="card stack">
        <h2>Your data</h2>
        <p class="muted" style="margin:6px 0 0;font-size:14px">${sync.isSignedIn() ? 'Your data is saved on this device and synced to your account.' : 'Everything is stored on this device only, in this browser. Export a backup regularly.'}</p>
        <div class="actions row wrap">
          <button class="btn" id="exp-json">Download backup (JSON)</button>
          <button class="btn" id="exp-csv">Export tasks (CSV)</button>
          <label class="btn">Restore backup…<input type="file" id="imp" accept="application/json,.json" hidden /></label>
        </div>
        <div class="row"><span class="muted" style="font-size:13px">${st.tasks.filter((t) => t.status !== 'carried').length} tasks · ${Object.values(st.days).filter((d) => d.closed).length} closed days</span><span class="spacer"></span><button class="btn small danger" id="reset">Erase all data</button></div>
      </div>
    </section>`;

  renderSyncCard($view.querySelector('#sync-card'));

  const f = $view.querySelector('#rec-form');
  const syncFreq = () => {
    $view.querySelector('#rec-weekly').hidden = f.freq.value !== 'weekly';
    $view.querySelector('#rec-monthly').hidden = f.freq.value !== 'monthly';
  };
  f.freq.addEventListener('change', syncFreq);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    safely(() => {
      const weekdays = [...f.querySelectorAll('[name=wd]:checked')].map((x) => Number(x.value));
      if (f.freq.value === 'weekly' && !weekdays.length) throw new Error('Pick at least one weekday.');
      store.addRecurring({
        title: f.title.value, freq: f.freq.value, weekdays,
        monthDay: Math.min(31, Math.max(1, Number(f.monthDay.value) || 1)),
        tags: parseTags(f.tags.value), priority: f.priority.checked,
      });
      toast('Recurring task added');
      renderSettings();
    });
  });
  $view.querySelectorAll('.list-plain [data-toggle]').forEach((b) => (b.onclick = () => { store.toggleRecurring(b.closest('li').dataset.id); renderSettings(); }));
  $view.querySelectorAll('.list-plain [data-del]').forEach((b) => (b.onclick = () => {
    if (!confirm('Delete this recurring task? Tasks already on your days stay.')) return;
    store.deleteRecurring(b.closest('li').dataset.id); renderSettings();
  }));
  $view.querySelector('#threshold').onchange = (e) => { store.setSetting('streakThreshold', Number(e.target.value)); toast('Streak target updated'); };

  const download = (name, text, type) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $view.querySelector('#exp-json').onclick = () => download(`day-planner-backup-${store.today()}.json`, store.exportJSON(), 'application/json');
  $view.querySelector('#exp-csv').onclick = () => download(`day-planner-tasks-${store.today()}.csv`, store.exportCSV(), 'text/csv');
  $view.querySelector('#imp').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (!confirm('Restoring replaces all current data with the backup. Continue?')) return;
    safely(async () => {
      try { store.importJSON(await file.text()); store.rollover(); toast('Backup restored'); renderSettings(); }
      catch (err) { toast(err.message || 'Could not read that file'); }
    });
  };
  $view.querySelector('#reset').onclick = () => {
    if (!confirm(`Erase ALL tasks, history and settings${sync.isSignedIn() ? ' on every synced device' : ' on this device'}? This can’t be undone.`)) return;
    if (!confirm('Really erase everything? Consider downloading a backup first.')) return;
    store.reset(); toast(sync.isSignedIn() ? 'All data erased on every synced device' : 'All data erased'); renderSettings();
  };
}

// ---------- sync card ----------
const signin = { email: '', codeSent: false, busy: false };
const ago = (d) => {
  if (!d) return 'not yet';
  const s = Math.round((Date.now() - d) / 1000);
  return s < 10 ? 'just now' : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};
function renderSyncCard(el) {
  if (!el) return;
  if (!sync.configured) {
    el.innerHTML = `<h2>Sync</h2><p class="muted" style="margin:6px 0 0;font-size:14px">Sync isn’t set up for this copy of the app yet, so data stays on this device.</p>`;
    return;
  }
  const st = syncStatus;
  if (sync.isSignedIn()) {
    const label = { syncing: 'Syncing…', synced: `Synced ${ago(st.lastSync)}`, offline: 'Offline — changes will sync when you’re back online', error: `Sync problem: ${st.error}`, idle: 'Connecting…' }[st.state] || '';
    el.innerHTML = `
      <h2>Sync</h2>
      <p style="margin:6px 0 0;font-size:14px">Signed in as <b>${esc(st.email)}</b>. Your tasks sync across every device you sign in on.</p>
      <div class="row wrap"><span class="chip ${st.state === 'synced' ? 'good' : st.state === 'error' ? 'danger' : st.state === 'offline' ? 'warn' : ''}">${esc(label)}</span><span class="spacer"></span>
        <button class="btn small" id="sync-now" ${st.state === 'syncing' ? 'disabled' : ''}>Sync now</button>
        <button class="btn small" id="sign-out">Sign out</button></div>`;
    el.querySelector('#sync-now').onclick = () => sync.syncNow();
    el.querySelector('#sign-out').onclick = () => {
      if (!confirm('Sign out on this device? Your tasks stay here, but stop syncing until you sign in again.')) return;
      sync.signOut(); toast('Signed out');
    };
    return;
  }
  el.innerHTML = `
    <h2>Sync across devices</h2>
    <p class="muted" style="margin:6px 0 0;font-size:14px">Sign in with your email to keep your phone and computer in sync. Tasks already on this device are kept and merged.</p>
    ${!signin.codeSent ? `
      <form id="si-email" class="add-form">
        <input class="input" type="email" name="email" required placeholder="you@example.com" autocomplete="email" value="${esc(signin.email)}" aria-label="Email" />
        <button class="btn primary" type="submit" ${signin.busy ? 'disabled' : ''}>${signin.busy ? 'Sending…' : 'Send code'}</button>
      </form>` : `
      <form id="si-code" class="stack">
        <p style="margin:0;font-size:14px">We emailed a code to <b>${esc(signin.email)}</b>. Enter it below.</p>
        <div class="add-form">
          <input class="input" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,10}" required placeholder="123456" aria-label="Code from email" />
          <button class="btn primary" type="submit" ${signin.busy ? 'disabled' : ''}>${signin.busy ? 'Checking…' : 'Sign in'}</button>
        </div>
        <div><button class="btn small ghost" type="button" id="si-back">Use a different email</button></div>
      </form>`}`;
  const run = async (fn) => {
    signin.busy = true; renderSyncCard(el);
    try { await fn(); } catch (e) { toast(e.message || 'Something went wrong'); }
    signin.busy = false; renderSyncCard(el);
  };
  el.querySelector('#si-email')?.addEventListener('submit', (e) => {
    e.preventDefault();
    signin.email = e.target.email.value.trim();
    run(async () => { await sync.sendCode(signin.email); signin.codeSent = true; toast('Code sent — check your email'); });
  });
  el.querySelector('#si-code')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = e.target.code.value;
    run(async () => {
      await sync.verifyCode(signin.email, code);
      signin.codeSent = false;
      toast('Signed in — syncing your tasks');
      await sync.syncNow();
    });
  });
  el.querySelector('#si-back')?.addEventListener('click', () => { signin.codeSent = false; renderSyncCard(el); });
}

// Re-render after data arrives from another device, unless the user is mid-edit.
function refreshFromSync() {
  const a = document.activeElement;
  const typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && a.value;
  if ($sheet.open || typing) return;
  route();
}

let syncStatus = { state: 'signed-out' };
const $syncChip = document.getElementById('sync-chip');
sync.onStatus((st) => {
  const wasIn = syncStatus.state !== 'signed-out';
  syncStatus = st;
  const signedInChanged = wasIn !== (st.state !== 'signed-out');
  if ($syncChip) {
    const show = sync.configured && st.state !== 'signed-out';
    $syncChip.hidden = !show;
    $syncChip.dataset.state = st.state;
    $syncChip.title = { syncing: 'Syncing…', synced: 'Synced', offline: 'Offline — will sync later', error: `Sync problem: ${st.error}`, idle: 'Connecting…' }[st.state] || '';
    $syncChip.querySelector('span').textContent = { syncing: 'Syncing', synced: 'Synced', offline: 'Offline', error: 'Sync issue', idle: '…' }[st.state] || '';
  }
  if (location.hash.startsWith('#/settings')) {
    if (signedInChanged) renderSettings();
    else renderSyncCard(document.getElementById('sync-card'));
  }
});

// =====================================================================
// BOOT: auto-close past days, and watch for midnight while open
// =====================================================================
function runRollover(announce) {
  const closed = store.rollover();
  if (closed.length && announce) {
    const carried = closed.reduce((n, c) => n + c.summary.carried, 0);
    toast(`Closed ${closed.length === 1 ? fmtShort(closed[0].date) : `${closed.length} past days`} automatically${carried ? ` · ${carried} task${carried > 1 ? 's' : ''} carried to today` : ''}`);
  }
  return closed.length > 0;
}

let lastToday = store.today();
function checkDayChange() {
  const t = store.today();
  if (t === lastToday) return;
  const wasViewingToday = currentDay() === lastToday || !location.hash.startsWith('#/day/');
  lastToday = t;
  runRollover(true);
  if (wasViewingToday && (location.hash === '' || location.hash.startsWith('#/day'))) location.hash = '#/day';
  route();
}
setInterval(checkDayChange, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDayChange(); });

runRollover(true);
route();
sync.startSync(store, { onRemote: refreshFromSync });

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Small debugging hook for the console.
window.__planner = { store, toDateStr };
