// Cloud sync via Supabase (auth by emailed one-time code + one JSON row per user).
// Uses plain fetch against Supabase's REST endpoints, so there's no extra library
// to download and the app still starts fine offline.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const AUTH_KEY = 'dayplanner.auth';
const base = SUPABASE_URL.replace(/\/+$/, '');
export const configured = !!(base && SUPABASE_ANON_KEY);

let session = (() => { try { return JSON.parse(localStorage.getItem(AUTH_KEY)); } catch { return null; } })();
const status = { state: session ? 'idle' : 'signed-out', lastSync: null, error: '' };
const subs = [];
const emit = () => subs.forEach((fn) => fn({ ...status, email: session?.user?.email || '' }));
export const onStatus = (fn) => { subs.push(fn); fn({ ...status, email: session?.user?.email || '' }); };
export const isSignedIn = () => !!session;

function setSession(s) {
  session = s;
  if (s) localStorage.setItem(AUTH_KEY, JSON.stringify(s));
  else localStorage.removeItem(AUTH_KEY);
}

async function call(path, { method = 'GET', body, token, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      apikey: SUPABASE_ANON_KEY,
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = data?.msg || data?.error_description || data?.message || data?.error || `Request failed (${res.status})`;
    const err = new Error(msg); err.status = res.status; throw err;
  }
  return data;
}

function saveTokens(d) {
  setSession({
    access_token: d.access_token,
    refresh_token: d.refresh_token,
    expires_at: d.expires_at || Math.floor(Date.now() / 1000) + (d.expires_in || 3600),
    user: { id: d.user.id, email: d.user.email },
  });
}

// ---- sign in ----
export async function sendCode(email) {
  try {
    await call('/auth/v1/otp', { method: 'POST', body: { email, create_user: true } });
  } catch (e) {
    if (e.status === 429) throw new Error('Too many codes requested. Please wait a minute and try again.');
    if (/signups? not allowed/i.test(e.message)) throw new Error('This email isn’t registered for this planner.');
    throw e;
  }
}
export async function verifyCode(email, code) {
  let d;
  try {
    d = await call('/auth/v1/verify', { method: 'POST', body: { type: 'email', email, token: code.trim() } });
  } catch (e) {
    if (e.status === 401 || e.status === 403) throw new Error('That code is wrong or has expired. Check the latest email, or request a new code.');
    throw e;
  }
  saveTokens(d);
  status.state = 'idle'; status.error = '';
  emit();
}
export async function signOut() {
  const token = session?.access_token;
  setSession(null);
  status.state = 'signed-out'; status.lastSync = null; status.error = '';
  emit();
  if (token) call('/auth/v1/logout', { method: 'POST', token }).catch(() => {});
}

async function accessToken() {
  if (!session) throw new Error('Not signed in');
  if (session.expires_at - 60 > Date.now() / 1000) return session.access_token;
  try {
    const d = await call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: session.refresh_token } });
    saveTokens(d);
    return session.access_token;
  } catch (e) {
    // A rejected refresh token means the sign-in is no longer valid.
    if (e.status === 400 || e.status === 401) { await signOut(); throw new Error('Signed out — please sign in again.'); }
    throw e;
  }
}

// ---- data ----
let store = null;
let running = null;
let again = false;

async function syncOnce() {
  const token = await accessToken();
  const uid = session.user.id;
  const rows = await call(`/rest/v1/planner_state?select=data&user_id=eq.${encodeURIComponent(uid)}`, { token });
  const remote = rows?.[0]?.data || null;
  const changed = store.mergeRemote(remote);
  if (changed) store.rollover(); // merged data may contain past days that are still open
  const local = store.getState();
  if (!remote || JSON.stringify(remote) !== JSON.stringify(local)) {
    await call('/rest/v1/planner_state', {
      method: 'POST', token,
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: { user_id: uid, data: local, updated_at: new Date().toISOString() },
    });
  }
  return changed;
}

// Run a sync; overlapping calls are coalesced into one follow-up run.
export async function syncNow() {
  if (!configured || !session) return false;
  if (running) { again = true; return running; }
  status.state = 'syncing'; emit();
  running = (async () => {
    let changed = false;
    try {
      do { again = false; changed = (await syncOnce()) || changed; } while (again);
      status.state = 'synced'; status.lastSync = new Date(); status.error = '';
    } catch (e) {
      // fetch() throws TypeError when the network is unreachable.
      const offline = !navigator.onLine || e instanceof TypeError;
      if (session) { status.state = offline ? 'offline' : 'error'; status.error = e.message; }
    } finally {
      running = null; emit();
    }
    if (changed) onRemoteChange?.();
    return changed;
  })();
  return running;
}

let onRemoteChange = null;
let pushTimer;
export function startSync(theStore, { onRemote } = {}) {
  store = theStore;
  onRemoteChange = onRemote;
  if (!configured) return;
  // Push local edits shortly after they happen.
  store.onChange(() => { clearTimeout(pushTimer); pushTimer = setTimeout(syncNow, 1200); });
  // Pull when the app comes back to the foreground, reconnects, or every minute while open.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
  window.addEventListener('online', () => syncNow());
  setInterval(() => { if (!document.hidden) syncNow(); }, 60000);
  syncNow();
}
