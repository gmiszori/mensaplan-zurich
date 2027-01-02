// ---------- sync chains ----------
//
// A sync chain keeps the settings the same on the visitor's devices: their filters, prices,
// language, starred dishes and favourite canteens (SYNCED). What only fits one device stays
// on it: the theme, sorting by location, expanded dishes and the usage reports.
//
// One device creates a chain: a random secret (32 bytes). Its other devices join through a
// link with the secret after # (#sync=...), shown as a QR code to scan with their camera, or to
// share, or copy and paste (on an iPhone, the app on the home screen doesn't get links its camera opens).
// From the secret, each device works out the chain's ID and the key that encrypts its settings
// (HKDF, AES-GCM): the server (see internal/chains) keeps only the encrypted settings under the
// ID, can't read them, and doesn't know whose they are. Creating a chain costs a puzzle (see
// stats.js). A device leaves by forgetting the secret; a chain no device opened for three months
// is deleted on the server.
//
// A change shows on the other devices at once: each one with the site in view waits at the server
// for the chain to change (see listen), which answers only then. Out of view, it doesn't wait, and
// catches up when it comes back. Requests that fail are tried again ever more rarely (see
// tryAgain), so devices don't press a server in trouble.
//
// Each setting keeps the time it was last changed, and the newest wins: two devices merge their
// settings this way, whatever order they sync in. Starred dishes and favourite canteens are
// merged one by one, so starring a dish on one device and another on the second keeps both; an
// unstarred one is remembered as gone (for a while: TOMBSTONE_KEEP). A device joining a chain
// takes the chain's settings, as its own count as never changed, and adds its stars and
// favourites. A change is sent a moment after it is made (PUSH_WAIT), so that several taps in a
// row go out as one.
//
// The state is in localStorage "mp-sync", apart from the settings: the secret, the version of
// the chain last seen (rev), the times, and the settings as last synced (base), to tell what
// changed since.

const SYNC_KEY = 'mp-sync';
const SYNCED = ['diet', 'hide', 'campuses', 'price', 'budget', 'overBelow', 'open', 'lang', 'mode', 'search', 'noFooter', 'hideNutrition', 'news', 'protein', 'goals'];
const PUSH_WAIT = 300;
const LISTEN_WAIT = 70 * 1000; // the server answers within 50 s (chains.WaitFor); later, the connection is gone
const RETRY_FIRST = 5 * 1000; // after a failure, doubled with each one after it
const RETRY_MOST = 5 * 60 * 1000;
const TOMBSTONE_KEEP = 200 * 24 * 3600; // seconds: longer than a chain lives unused
const openedBySyncLink = location.hash.startsWith('#sync='); // see also the analytics in start.js
const syncPage = dialog.querySelector('[data-page="sync"]');

// Times of changes are whole seconds, as the chain keeps them.
const syncClock = () => Math.floor(Date.now() / 1000);

let savedChain = null; // the chain's text in localStorage, as this tab last read or saved it (see followTabs)
let chain = readChain();
let syncedAt = 0;
let syncState = 'pending'; // how the last sync went: synced, pending or failed
let pushTimer = 0;
let syncing = null;
let syncAgain = false;
let lastSeen = null; // { rev, doc }: the chain as the server had it when this page last heard
let listening = null; // the AbortController of the question under way (see listen)
let failures = 0; // in a row, of changing the chain or waiting for a change
let retryTimer = 0;

function readChain() {
  try {
    savedChain = localStorage.getItem(SYNC_KEY);
    const c = JSON.parse(savedChain);
    if (c && typeof c.secret === 'string' && c.items && c.times) {
      // From before the goals: what they are now came from "Cheapest first" (see MIGRATIONS), and
      // is as old as that. As a new change, it would win over goals chosen on another device.
      if (c.base && !('goals' in c.base)) {
        c.base.goals = settings.goals;
        c.times.goals = c.times.cheapest || 0;
      }
      return c;
    }
  } catch { /* none */ }
  return null;
}

function saveChain() {
  const text = chain && JSON.stringify(chain);
  try {
    if (chain) localStorage.setItem(SYNC_KEY, text);
    else localStorage.removeItem(SYNC_KEY);
    savedChain = text;
  } catch { /* synced again next time */ }
}

const syncedNow = () => Object.fromEntries(SYNCED.map((key) => [key, settings[key] ?? null]));
const listed = () => ({ star: settings.star.map((name) => [starKey(name), name]), fav: settings.fav.map((id) => [id, id]) });

// begin makes the state of a chain, with this device's settings as changed at time (0: never).
function begin(secret, time) {
  const c = { secret, rev: 0, times: {}, items: { star: {}, fav: {} }, base: syncedNow() };
  for (const key of SYNCED) c.times[key] = time;
  for (const [kind, pairs] of Object.entries(listed())) {
    for (const [key, value] of pairs) c.items[kind][key] = [value, time];
  }
  return c;
}

// noteSettingsChange is called whenever the settings are saved (saveSettings): it notes the
// time of what changed since, and sends it a moment later.
function noteSettingsChange() {
  if (!chain) return;
  // Always later than the change before it, wherever that was made: two changes within a second,
  // or a clock that is behind another device's, would else lose to the older one.
  const now = syncClock();
  const after = (time) => Math.max(now, (time || 0) + 1);
  const current = syncedNow();
  for (const key of SYNCED) {
    if (JSON.stringify(current[key]) !== JSON.stringify(chain.base[key] ?? null)) chain.times[key] = after(chain.times[key]);
  }
  for (const [kind, pairs] of Object.entries(listed())) {
    const items = chain.items[kind];
    const present = new Map(pairs);
    for (const [key, value] of present) {
      if (!items[key] || items[key][0] === null) items[key] = [value, after(items[key]?.[1])];
    }
    for (const key of Object.keys(items)) {
      if (items[key][0] !== null && !present.has(key)) items[key] = [null, after(items[key][1])];
    }
  }
  chain.base = current;
  saveChain();
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = 0;
    syncNow();
  }, PUSH_WAIT);
}

// The settings as synced: { v: 1, s: { key: [value, time] }, star: { key: [name or null, time] },
// fav: { id: [id or null, time] } }. values are the settings it has.
function localDoc(of = chain, values = settings) {
  return {
    v: 1,
    s: Object.fromEntries(SYNCED.map((key) => [key, [values[key] ?? null, of.times[key] || 0]])),
    star: { ...of.items.star }, // a copy: lastSeen mustn't change with the chain
    fav: { ...of.items.fav },
  };
}

// The newer of two [value, time]; on the same time, the same one on every device.
const newer = (a, b) => {
  if (!a || !b) return a || b;
  if (a[1] !== b[1]) return b[1] > a[1] ? b : a;
  return JSON.stringify(b[0]) > JSON.stringify(a[0]) ? b : a;
};

// mergeDocs merges two devices' settings. Keys this version doesn't know (from a newer one)
// are kept for the others.
function mergeDocs(a, b) {
  const out = { v: 1, s: {}, star: {}, fav: {} };
  const keys = (x, y) => new Set([...Object.keys(x || {}), ...Object.keys(y || {})]);
  for (const key of keys(a.s, b.s)) out.s[key] = newer(a.s?.[key], b.s?.[key]);
  const oldest = syncClock() - TOMBSTONE_KEEP;
  for (const kind of ['star', 'fav']) {
    for (const key of keys(a[kind], b[kind])) {
      const item = newer(a[kind]?.[key], b[kind]?.[key]);
      if (item[0] !== null || item[1] > oldest) out[kind][key] = item;
    }
  }
  return out;
}

// sorted writes a doc with its keys in order, to compare two.
const sorted = (v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${sorted(v[k])}`).join(',')}}`
  : JSON.stringify(v));

// applyDoc makes the merged settings this device's and shows them.
function applyDoc(doc) {
  const before = sorted([syncedNow(), [...settings.star].sort(), [...settings.fav].sort()]);
  const modeBefore = settings.mode;
  takeDoc(doc);
  if (sorted([syncedNow(), [...settings.star].sort(), [...settings.fav].sort()]) === before) return;
  storeSettings();
  if (settings.mode !== modeBefore) showMode();
  showSyncedSettings();
}

function takeDoc(doc) {
  for (const key of SYNCED) {
    let value = doc.s[key]?.[0] ?? null;
    if (['hide', 'campuses'].includes(key)) value = stringsIn(value);
    if (key === 'goals') value = cleanGoals(value);
    if (value === null) delete settings[key];
    else settings[key] = value;
    chain.times[key] = doc.s[key]?.[1] || 0;
  }
  for (const kind of ['star', 'fav']) {
    const live = Object.values(doc[kind]).filter(([value]) => typeof value === 'string')
      .sort((x, y) => y[1] - x[1]).map(([value]) => value);
    const same = live.length === settings[kind].length && live.every((v) => settings[kind].includes(v));
    if (!same) settings[kind] = live; // newest first, as starring puts them
  }
  chain.items = { star: { ...doc.star }, fav: { ...doc.fav } }; // copies, as in localDoc
  chain.base = syncedNow();
}

// showSyncedSettings shows settings that came from another device, as if chosen here.
function showSyncedSettings() {
  showSettingsSheet();
  applySetting.lang();
  applySetting.noFooter();
  root.toggleAttribute('data-hide-nutrition', settings.hideNutrition === true);
  showPrices();
  for (const card of cards) markFavourite(card);
  markStarred([...document.querySelectorAll('.dish')]);
  sortAllDishes();
  lastLayout = '';
  showSearch(); // also applies the filters
  if (!dialog.querySelector('.sheet-page[data-page="star"]').hidden) showStarredNext(); // its list is new
  if (weekSheet.open) showWeek(); // the filters leave out other dishes now
}

// ---- other tabs ----

// Every open tab keeps the settings and the chain in memory and saves them whole. So it has to take
// over what another tab saved, or its own next change would undo that: an allergen filtered out
// there, say. Nothing is saved for it, so tabs don't go on answering each other, unless this tab
// has a newer change that the other one's saving has just overwritten.
function followTabs() {
  try {
    if (localStorage.getItem('mp') === savedSettings && localStorage.getItem(SYNC_KEY) === savedChain) return;
  } catch { return; } // no storage, nothing shared
  const before = { ...settings };
  const saved = cleanSettings(readSettings()); // the defaults, if the visitor cleared the site's data
  const theirs = readChain();
  // In a chain, every change has its time: what it syncs is merged by those, as with another device.
  // The settings may be here a moment before the chain that has their times.
  const sameChain = chain !== null && theirs?.secret === chain.secret;
  for (const key of new Set([...Object.keys(settings), ...Object.keys(saved)])) {
    if (sameChain && [...SYNCED, 'star', 'fav'].includes(key)) continue;
    if (key in saved) settings[key] = saved[key];
    else delete settings[key];
  }
  if (sameChain) {
    const doc = localDoc(theirs, theirs.base ?? settings);
    takeDoc(mergeDocs(localDoc(), doc));
    chain.rev = Math.max(chain.rev, theirs.rev);
    if (sorted(localDoc()) !== sorted(doc)) {
      storeSettings();
      saveChain();
    }
  } else if (chain || theirs) { // the other tab joined a chain, or left it
    forgetChain();
    chain = theirs;
    showSync();
    if (document.visibilityState === 'visible') syncNow(); // else once it is
  }
  if (sorted(settings) === sorted(before)) return;
  if (settings.mode !== before.mode) showMode();
  for (const key of ['theme', 'openAll', 'near']) if (settings[key] !== before[key]) applySetting[key]();
  showSyncedSettings();
}
window.addEventListener('storage', (e) => {
  if (['mp', SYNC_KEY, null].includes(e.key)) followTabs(); // null: everything was cleared
});
// Browsers stop tabs out of sight, which then aren't told.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') followTabs();
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) followTabs();
});

// ---- encryption ----

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64url = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const canSync = () => body.dataset.sync === 'on' && Boolean(window.crypto?.subtle) && typeof Worker === 'function'
  && typeof CompressionStream === 'function';

// chainKeys works out a chain's ID (128 bits, hex) and its key from its secret.
async function chainKeys(secret) {
  const raw = await crypto.subtle.importKey('raw', fromBase64url(secret), 'HKDF', false, ['deriveBits', 'deriveKey']);
  const params = (info) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode(info) });
  const idBits = new Uint8Array(await crypto.subtle.deriveBits(params('mensaplan sync id'), raw, 128));
  const key = await crypto.subtle.deriveKey(params('mensaplan sync key'), raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { id: [...idBits].map((b) => b.toString(16).padStart(2, '0')).join(''), idBits, key };
}

// What the chain keeps is smaller than the doc, as the server takes at most 12 KB (MaxData in
// internal/chains): { v: 2, t: the newest time, s: { key: [value, t - time] },
// star: [[name, t - time] or [key, t - time, 0] for one unstarred], fav: alike }, compressed.
// A hundred starred dishes then take about 2 to 3 KB.
function packDoc(doc) {
  const items = Object.values(doc.s).concat(Object.values(doc.star), Object.values(doc.fav));
  const t = Math.max(0, ...items.map((item) => item[1]));
  const age = (time) => (time ? t - time : -1); // -1: never changed
  const list = (kind) => Object.entries(doc[kind]).map(([key, [value, time]]) => (value === null ? [key, age(time), 0] : [value, age(time)]));
  return {
    v: 2, t, s: Object.fromEntries(Object.entries(doc.s).map(([key, [value, time]]) => [key, [value, age(time)]])),
    star: list('star'), fav: list('fav'),
  };
}

function unpackDoc(packed) {
  if (!packed || packed.v !== 2 || typeof packed.t !== 'number' || typeof packed.s !== 'object'
    || !Array.isArray(packed.star) || !Array.isArray(packed.fav)) throw new Error('not settings');
  const time = (age) => (age < 0 ? 0 : packed.t - age);
  const items = (list, keyOf) => Object.fromEntries(list.filter((item) => typeof item[0] === 'string').map(([text, age, gone]) => (
    gone === 0 ? [text, [null, time(age)]] : [keyOf(text), [text, time(age)]])));
  return {
    v: 1, s: Object.fromEntries(Object.entries(packed.s).map(([key, [value, age]]) => [key, [value, time(age)]])),
    star: items(packed.star, starKey), fav: items(packed.fav, (id) => id),
  };
}

const streamed = async (bytes, transform) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer());

async function encrypt(keys, doc) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = await streamed(new TextEncoder().encode(JSON.stringify(packDoc(doc))), new CompressionStream('deflate-raw'));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: keys.idBits }, keys.key, plain);
  return base64url([...iv, ...new Uint8Array(sealed)]);
}

async function decrypt(keys, data) {
  const raw = fromBase64url(data);
  const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: keys.idBits }, keys.key, raw.slice(12));
  const plain = await streamed(new Uint8Array(opened), new DecompressionStream('deflate-raw'));
  return unpackDoc(JSON.parse(new TextDecoder().decode(plain)));
}

async function syncCall(path, request, signal = null) {
  const response = await fetch(`/api/sync/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), cache: 'no-store', signal,
  });
  let data = null;
  try { data = await response.json(); } catch { /* an error's text */ }
  return { status: response.status, data };
}

// ---- syncing ----

// syncNow merges this device's settings with the chain's, sends the result when it differs, and
// then listens for the next change. told is the chain, when the server just told of a change. One
// sync at a time; a change meanwhile syncs again after it.
function syncNow(told = null) {
  if (syncing) {
    syncAgain = true;
    return syncing;
  }
  clearTimeout(retryTimer);
  stopListening();
  syncing = runSync(told).catch(() => {
    showSyncStatus('failed');
    lastSeen = null; // so that the next one asks the server, and can say it is synced
    tryAgain();
  }).finally(() => {
    syncing = null;
    if (syncAgain) {
      syncAgain = false;
      syncNow();
    } else {
      listen();
    }
  });
  return syncing;
}

// tryAgain syncs again after a failure: later with each one in a row, and not at the same time
// as all the other devices that failed with it (when the server restarts, say).
function tryAgain() {
  failures += 1;
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => syncNow(), Math.min(RETRY_MOST, RETRY_FIRST * 2 ** (failures - 1)) * (0.5 + Math.random()));
}

function syncedJustNow() {
  syncedAt = Date.now();
  showSyncStatus('synced');
}

async function runSync(told) {
  if (!chain || !canSync()) return;
  if (offlineNow()) {
    showSyncStatus('pending'); // goes on once the server answers again (see setConnection)
    lastSeen = null;
    return;
  }
  const { secret } = chain;
  const keys = await chainKeys(secret);
  const left = () => chain?.secret !== secret; // the visitor, meanwhile
  // The chain as the server has it: as it just told, or as this page last heard. That may have
  // changed since, but then the server refuses the change, or tells as soon as it is listened to.
  // Only a page just opened asks for it.
  let remote = told ? { rev: told.rev, doc: await decrypt(keys, told.data) } : lastSeen;
  for (let attempt = 0; attempt < 4 && !left(); attempt++) {
    const asked = !remote;
    if (asked) {
      const pulled = await syncCall('pull', { id: keys.id });
      if (left()) return;
      if (pulled.status === 404) {
        // Deleted after three months unused, or a link to a chain that never was.
        leaveChain(chain.rev > 0 ? 'syncGone' : 'syncNoChain');
        return;
      }
      if (pulled.status !== 200 || !pulled.data) throw new Error(`pull: ${pulled.status}`);
      remote = { rev: pulled.data.rev, doc: await decrypt(keys, pulled.data.data) };
      if (left()) return;
    }
    followTabs(); // or what another tab has just saved would be overwritten
    if (left()) return;
    const merged = mergeDocs(localDoc(), remote.doc);
    applyDoc(merged);
    chain.rev = remote.rev;
    lastSeen = remote;
    saveChain();
    if (sorted(merged) === sorted(remote.doc)) {
      if (told || asked || attempt > 0) syncedJustNow();
      return;
    }
    const pushed = await syncCall('push', { id: keys.id, rev: remote.rev, data: await encrypt(keys, merged) });
    if (left()) return;
    if (pushed.status === 409 && pushed.data) { // another device was quicker: merge with its settings
      remote = { rev: pushed.data.rev, doc: await decrypt(keys, pushed.data.data) };
      continue;
    }
    if (pushed.status === 404) { // gone: pulling it tells why
      remote = null;
      continue;
    }
    if (pushed.status !== 200) throw new Error(`push: ${pushed.status}`);
    chain.rev = pushed.data.rev;
    lastSeen = { rev: chain.rev, doc: merged };
    saveChain();
    failures = 0;
    syncedJustNow();
    return;
  }
  if (!left()) throw new Error('other devices were always quicker');
}

// listen waits at the server until another device changes the chain (chains.WaitFor at most, then
// asks again), and syncs then. The question also tells of a change missed while not listening, as
// it names the version this device has. Only with the page in view and a connection.
async function listen() {
  if (!chain || chain.rev === 0 || listening || syncing || !canSync() || offlineNow() || document.visibilityState !== 'visible') return;
  const controller = new AbortController();
  listening = controller;
  const { secret, rev } = chain;
  const giveUp = setTimeout(() => controller.abort(), LISTEN_WAIT);
  let answer = null;
  try {
    const { id } = await chainKeys(secret);
    answer = await syncCall('wait', { id, rev }, controller.signal);
  } catch { /* no connection */ }
  clearTimeout(giveUp);
  if (listening !== controller) return; // stopped meanwhile
  listening = null;
  if (answer?.status === 200 && answer.data) {
    failures = 0;
    syncNow(answer.data);
  } else if (answer?.status === 204) {
    // Nothing new there, but a change made here may not have been sent yet: it is tried again.
    if (lastSeen && sorted(mergeDocs(localDoc(), lastSeen.doc)) === sorted(lastSeen.doc)) {
      failures = 0;
      syncedJustNow();
    }
    listen();
  } else {
    // Too many devices waiting, a server in trouble, or no such chain any more: the next sync
    // asks for the chain.
    if (answer?.status === 404) lastSeen = null;
    tryAgain();
  }
}

function stopListening() {
  listening?.abort();
  listening = null;
}

// createChain starts a chain with this device's settings.
async function createChain() {
  showSyncView('working');
  try {
    const secret = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const fresh = begin(secret, syncClock());
    const keys = await chainKeys(secret);
    const challenge = await fetch('/api/sync/challenge', { cache: 'no-store' }).then((r) => r.json());
    const seed = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(challenge.c)));
    const nonce = await solvePuzzle(seed, challenge.bits);
    if (typeof nonce !== 'string') throw new Error('puzzle not solved');
    const doc = localDoc(fresh);
    const pushed = await syncCall('push', { id: keys.id, rev: 0, data: await encrypt(keys, doc), c: challenge.c, n: nonce });
    if (pushed.status !== 200) throw new Error(`create: ${pushed.status}`);
    chain = fresh;
    chain.rev = pushed.data.rev;
    lastSeen = { rev: chain.rev, doc };
    syncedJustNow();
    noteSettingsChange(); // what was changed meanwhile; also saves the chain, and starts listening
  } catch {
    chain = null;
    showSyncError('syncFailed');
  }
  showSync();
}

// joinChain joins the chain of secret: its settings replace this device's, stars and
// favourites are combined.
async function joinChain(secret) {
  forgetChain();
  chain = begin(secret, 0);
  saveChain();
  showSync();
  await syncNow();
  showSync();
}

// forgetChain ends everything under way for the chain this device is in.
function forgetChain() {
  chain = null;
  lastSeen = null;
  syncState = 'pending';
  failures = 0;
  stopListening();
  clearTimeout(pushTimer);
  clearTimeout(retryTimer);
  pushTimer = 0;
}

function leaveChain(reason = '') {
  forgetChain();
  saveChain();
  showSync();
  if (reason) showSyncError(reason);
}

// The secret in a sync link, or null.
function linkSecret(text) {
  const match = /#sync=([A-Za-z0-9_-]{43})\s*$/.exec(text.trim());
  return match && fromBase64url(match[1]).length === 32 ? match[1] : null;
}
const chainLink = () => new URL(`/#sync=${chain.secret}`, location.href).href;

// ---- the sync page of the settings ----

let joining = null; // the secret of a link opened, until joined or cancelled

function showSyncView(view) {
  for (const el of syncPage.querySelectorAll('[data-sync-view]')) el.hidden = el.dataset.syncView !== view;
}

function showSyncError(key) {
  const el = document.getElementById('sync-error');
  setText(el, key);
  el.hidden = false;
}

function showSync() {
  if (!syncPage) return;
  setText(document.getElementById('sync-summary'), chain ? 'syncSummaryOn' : 'syncSummaryOff');
  if (!canSync()) {
    showSyncView('unavailable');
    return;
  }
  if (joining) {
    showSyncView('join');
    syncPage.querySelector('[data-sync-leaves]').hidden = !chain || chain.secret === joining;
    return;
  }
  if (!chain) {
    showSyncView('off');
    return;
  }
  document.getElementById('sync-error').hidden = true;
  showSyncView('on');
  const qr = document.getElementById('sync-qr');
  if (qr.dataset.secret !== chain.secret) {
    qr.replaceChildren(qrSVG(chainLink()) || '');
    qr.dataset.secret = chain.secret;
  }
  showSyncStatus();
}

function showSyncStatus(state = syncState) {
  syncState = state;
  const el = document.getElementById('sync-status');
  if (!el || !chain) return;
  if (state === 'synced') {
    const time = new Date(syncedAt).toLocaleTimeString(language() === 'de' ? 'de-CH' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
    setText(el, 'syncedAt');
    for (const span of el.querySelectorAll('span')) span.textContent += ` ${time}`;
  } else {
    setText(el, state === 'failed' ? 'syncFailedNow' : 'syncPending');
  }
}

if (syncPage) {
  document.getElementById('sync-start').addEventListener('click', createChain);
  document.getElementById('sync-join-pasted').addEventListener('click', () => {
    const secret = linkSecret(document.getElementById('sync-link').value);
    if (!secret) {
      showSyncError('syncBadLink');
      return;
    }
    document.getElementById('sync-link').value = '';
    document.getElementById('sync-error').hidden = true;
    joining = secret;
    showSync();
  });
  document.getElementById('sync-join').addEventListener('click', () => {
    const secret = joining;
    joining = null;
    if (chain?.secret !== secret) joinChain(secret);
    else showSync();
  });
  document.getElementById('sync-cancel').addEventListener('click', () => {
    joining = null;
    showSync();
  });
  document.getElementById('sync-leave').addEventListener('click', () => leaveChain());
  document.getElementById('sync-copy').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    try {
      await navigator.clipboard.writeText(chainLink());
    } catch {
      return;
    }
    setText(button, 'linkCopied');
    clearTimeout(button.copied);
    button.copied = setTimeout(() => setText(button, 'syncCopy'), COPIED_FOR);
  });
  // The phone's share sheet gets the link alone: joining takes what is pasted up to its end.
  const shareLink = document.getElementById('sync-share');
  shareLink.hidden = typeof navigator.share !== 'function';
  shareLink.addEventListener('click', () => {
    navigator.share({ url: chainLink() }).catch(() => { /* closed without sharing */ });
  });
  dialog.addEventListener('click', (e) => {
    if (e.target.closest('[data-open-page="sync"]')) showSync();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      failures = 0;
      syncNow(); // and listens again
      return;
    }
    stopListening();
    clearTimeout(retryTimer);
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = 0;
      syncNow(); // a change just made goes out before the page may be closed
    }
  });
  window.addEventListener('online', () => syncNow());

  // A sync link opened (from a QR code, say): the address loses the secret at once, and the
  // settings open on the sync page, asking whether to join. It says whether they did.
  const openLink = () => {
    if (!location.hash.startsWith('#sync=')) return false;
    const secret = linkSecret(location.hash);
    history.replaceState(history.state, '', location.pathname + location.search);
    if (!secret || !canSync()) return false;
    joining = secret;
    showSync();
    if (!dialog.open) openSheet(dialog);
    showPage('sync');
    return true;
  };
  showSync();
  if (!openLink() && chain) syncNow();
  window.addEventListener('hashchange', openLink); // a link pasted into the address of the open page
}
