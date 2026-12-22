// ---------- sync chains ----------
//
// A sync chain keeps the settings the same on the visitor's devices: their filters, prices,
// language, starred dishes and favourite canteens (SYNCED). What only fits one device stays
// on it: the theme, sorting by location, expanded dishes and the usage reports.
//
// One device creates a chain: a random secret (32 bytes). Its other devices join through a
// link with the secret after # (#sync=...), shown as a QR code to scan with their camera, or to
// copy and paste (on an iPhone, the app on the home screen doesn't get links its camera opens).
// From the secret, each device works out the chain's ID and the key that encrypts its settings
// (HKDF, AES-GCM): the server (see internal/chains) keeps only the encrypted settings under the
// ID, can't read them, and doesn't know whose they are. Creating a chain costs a puzzle (see
// stats.js). A device leaves by forgetting the secret; a chain no device opened for six months
// is deleted on the server.
//
// Each setting keeps the time it was last changed, and the newest wins: two devices merge their
// settings this way, whatever order they sync in. Starred dishes and favourite canteens are
// merged one by one, so starring a dish on one device and another on the second keeps both; an
// unstarred one is remembered as gone (for a while: TOMBSTONE_KEEP). A device joining a chain
// takes the chain's settings, as its own count as never changed, and adds its stars and
// favourites. A change is sent a moment after it is made (PUSH_WAIT); the chain is fetched
// when the site opens or comes back into view.
//
// The state is in localStorage "mp-sync", apart from the settings: the secret, the version of
// the chain last seen (rev), the times, and the settings as last synced (base), to tell what
// changed since.

const SYNC_KEY = 'mp-sync';
const SYNCED = ['diet', 'hide', 'campuses', 'price', 'budget', 'overBelow', 'open', 'lang', 'mode', 'search', 'noFooter', 'hideNutrition', 'news', 'protein', 'cheapest'];
const PUSH_WAIT = 1500;
const SYNC_AGAIN = 60 * 1000; // coming back into view syncs, if the last time was longer ago
const TOMBSTONE_KEEP = 200 * 24 * 3600; // seconds: longer than a chain lives unused
const syncPage = dialog.querySelector('[data-page="sync"]');

// Times of changes are whole seconds, as the chain keeps them.
const syncClock = () => Math.floor(Date.now() / 1000);

let chain = readChain();
let syncedAt = 0;
let pushTimer = 0;
let syncing = null;
let syncAgain = false;

function readChain() {
  try {
    const c = JSON.parse(localStorage.getItem(SYNC_KEY));
    if (c && typeof c.secret === 'string' && c.items && c.times) return c;
  } catch { /* none */ }
  return null;
}

function saveChain() {
  try {
    if (chain) localStorage.setItem(SYNC_KEY, JSON.stringify(chain));
    else localStorage.removeItem(SYNC_KEY);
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
  const now = syncClock();
  const current = syncedNow();
  for (const key of SYNCED) {
    if (JSON.stringify(current[key]) !== JSON.stringify(chain.base[key] ?? null)) chain.times[key] = now;
  }
  for (const [kind, pairs] of Object.entries(listed())) {
    const items = chain.items[kind];
    const present = new Map(pairs);
    for (const [key, value] of present) {
      if (!items[key] || items[key][0] === null) items[key] = [value, now];
    }
    for (const key of Object.keys(items)) {
      if (items[key][0] !== null && !present.has(key)) items[key] = [null, now];
    }
  }
  chain.base = current;
  saveChain();
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => syncNow(), PUSH_WAIT);
}

// The settings as synced: { v: 1, s: { key: [value, time] }, star: { key: [name or null, time] },
// fav: { id: [id or null, time] } }.
function localDoc() {
  return {
    v: 1,
    s: Object.fromEntries(SYNCED.map((key) => [key, [settings[key] ?? null, chain.times[key] || 0]])),
    star: chain.items.star,
    fav: chain.items.fav,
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
  for (const key of SYNCED) {
    let value = doc.s[key]?.[0] ?? null;
    if (['hide', 'campuses'].includes(key) && value !== null && !Array.isArray(value)) value = null;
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
  chain.items = { star: doc.star, fav: doc.fav };
  chain.base = syncedNow();
  if (sorted([syncedNow(), [...settings.star].sort(), [...settings.fav].sort()]) === before) return;
  storeSettings();
  if (settings.mode !== modeBefore) {
    location.reload();
    return;
  }
  showSyncedSettings();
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
}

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

async function syncCall(path, request) {
  const response = await fetch(`/api/sync/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), cache: 'no-store',
  });
  let data = null;
  try { data = await response.json(); } catch { /* an error's text */ }
  return { status: response.status, data };
}

// ---- syncing ----

// syncNow fetches the chain, merges it with this device's settings, and sends the result when
// it differs. One sync at a time; a change meanwhile syncs again after it.
function syncNow() {
  if (syncing) {
    syncAgain = true;
    return syncing;
  }
  syncing = runSync().catch(() => showSyncStatus('failed')).finally(() => {
    syncing = null;
    if (syncAgain) {
      syncAgain = false;
      syncNow();
    }
  });
  return syncing;
}

async function runSync() {
  if (!chain || !canSync()) return;
  if (offlineNow()) {
    showSyncStatus('pending');
    return;
  }
  const keys = await chainKeys(chain.secret);
  for (let attempt = 0; attempt < 4 && chain; attempt++) {
    const pulled = await syncCall('pull', { id: keys.id });
    if (pulled.status === 404) {
      // Deleted after six months unused, or a link to a chain that never was.
      leaveChain(chain.rev > 0 ? 'syncGone' : 'syncNoChain');
      return;
    }
    if (pulled.status !== 200 || !pulled.data) throw new Error(`pull: ${pulled.status}`);
    const remote = await decrypt(keys, pulled.data.data);
    const merged = mergeDocs(localDoc(), remote);
    applyDoc(merged);
    chain.rev = pulled.data.rev;
    saveChain();
    if (sorted(merged) !== sorted(remote)) {
      const pushed = await syncCall('push', { id: keys.id, rev: chain.rev, data: await encrypt(keys, merged) });
      if (pushed.status === 409) continue; // another device was quicker: merge with its settings
      if (pushed.status !== 200) throw new Error(`push: ${pushed.status}`);
      chain.rev = pushed.data.rev;
      saveChain();
    }
    syncedAt = Date.now();
    showSyncStatus('synced');
    return;
  }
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
    chain = fresh;
    const pushed = await syncCall('push', { id: keys.id, rev: 0, data: await encrypt(keys, localDoc()), c: challenge.c, n: nonce });
    if (pushed.status !== 200) throw new Error(`create: ${pushed.status}`);
    chain.rev = pushed.data.rev;
    saveChain();
    syncedAt = Date.now();
  } catch {
    chain = null;
    showSyncError('syncFailed');
  }
  showSync();
}

// joinChain joins the chain of secret: its settings replace this device's, stars and
// favourites are combined.
async function joinChain(secret) {
  chain = begin(secret, 0);
  saveChain();
  showSync();
  await syncNow();
  showSync();
}

function leaveChain(reason = '') {
  chain = null;
  saveChain();
  clearTimeout(pushTimer);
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
  showSyncStatus(syncedAt ? 'synced' : 'pending');
}

function showSyncStatus(state) {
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
  dialog.addEventListener('click', (e) => {
    if (e.target.closest('[data-open-page="sync"]')) showSync();
  });
  // Another device's changes, when the site comes back into view.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && pushTimer) {
      clearTimeout(pushTimer);
      syncNow(); // a change just made goes out before the page may be closed
    } else if (document.visibilityState === 'visible' && Date.now() - syncedAt > SYNC_AGAIN) {
      syncNow();
    }
  });
  window.addEventListener('online', () => syncNow());

  // A sync link opened (from a QR code, say): the address loses the secret at once, and the
  // settings open on the sync page, asking whether to join.
  const opened = location.hash.startsWith('#sync=') ? linkSecret(location.hash) : null;
  if (location.hash.startsWith('#sync=')) history.replaceState(history.state, '', location.pathname + location.search);
  showSync();
  if (opened && canSync()) {
    joining = opened;
    showSync();
    openSheet(dialog);
    showPage('sync');
  } else if (chain) {
    syncNow();
  }
}
