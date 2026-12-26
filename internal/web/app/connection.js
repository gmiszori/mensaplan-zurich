// ---------- the connection ----------
//
// sw.js sees every request to the server, so it knows best whether the server can be
// reached, and tells this page whenever that changes (see the connection in sw.js); the
// device's own word only counts when it says offline, as iPhones say they are online in
// flight mode too. So while the page is in view, sw.js asks the server (a few hundred bytes)
// every PROBE_EVERY while offline or not known to be online, and every PROBE_ONLINE_EVERY
// while online: at lunchtime, many open pages asking every few seconds would add up, and a
// request that fails tells sw.js at once anyway. It also asks as soon as the page comes back
// into view or the device says it is online. That way going offline is noticed also while
// nothing is tapped, and coming back too. While offline, the notice shows whatever day is
// shown and the picker offers only the saved days. Once the server answers again, the notice
// goes, every day is offered again, and a saved copy being shown is checked (see checkSaved).
//
// Some browsers have no sw.js: those within other apps on iPhones, or with all site data blocked.
// There this page asks the server itself, as often (see askServer).

const PROBE_EVERY = 10000;
const PROBE_ONLINE_EVERY = 60000;

let wentOffline = false;
function setConnection(state) {
  if ((state !== 'online' && state !== 'offline') || state === connection) return;
  connection = state;
  if (state === 'offline') {
    // Once a page view: it went offline.
    if (!wentOffline) countUse('offline');
    wentOffline = true;
    showOffline();
    markOfflineDays();
    return;
  }
  if (leavePastDay()) return; // it waited for a connection
  offlineNotice.hidden = true;
  for (const link of dayLinks) offerDay(link, true);
  syncNow(); // the sync chain, which waited for a connection
  if (recheck) recheck();
  else saveDays();
}

// hasWorker says whether sw.js answers this page: not on the very first visit, until it has started.
const hasWorker = () => Boolean(navigator.serviceWorker?.controller);

// askServer is what sw.js does for a probe, by this page itself.
const SERVER_WAIT = 3000; // as long as sw.js waits
async function askServer() {
  const controller = new AbortController();
  const giveUp = setTimeout(() => controller.abort(), SERVER_WAIT);
  try {
    const response = await fetch('/api/days', { cache: 'no-store', signal: controller.signal });
    if (response.status >= 500) return { connection: 'offline' };
    const days = response.ok ? await response.json() : null;
    return { connection: 'online', version: response.headers.get('X-Mensaplan-Version'), updated: response.headers.get('X-Mensaplan-Updated'), ...(days && { days }) };
  } catch {
    return { connection: 'offline' };
  } finally {
    clearTimeout(giveUp);
  }
}

// probe asks sw.js whether the server can be reached, and for the site's version there; unless
// now, only once PROBE_ONLINE_EVERY has passed since the last time while online. With back, the
// visitor just came back to the page.
const BACK_WAIT = 1500;
let probedAt = 0;
function probe(now, back = false) {
  if (document.visibilityState !== 'visible') return;
  if (!now && connection === 'online' && Date.now() - probedAt < PROBE_ONLINE_EVERY) return;
  probedAt = Date.now();
  const asked = performance.now();
  const wasAway = back && Date.now() - leftAt >= AWAY_LONG;
  (hasWorker() ? askWorker({ probe: true, version: true }) : askServer()).then((answer) => {
    // A worker of the version before answers with the connection alone.
    setConnection(typeof answer === 'string' ? answer : answer?.connection);
    noteUpdated(answer);
    if (!answer?.version) return;
    if (answer.version === versionOf(document)) {
      if (answer.days) checkMenus(answer.days);
      return;
    }
    updateWaiting = true;
    // Coming back after a while is like opening the site (see updateWaiting), so the new version
    // opens, unless the answer took long or the visitor is using the page already: then the next time.
    if (wasAway && usedAt < asked && performance.now() - asked < BACK_WAIT && document.visibilityState === 'visible') {
      leavePage(() => location.reload());
    }
  });
}

// The footer's "Menus last updated" is part of the page, and a saved copy stays as long as its
// menus do, however often the server fetched them since. So the server says the time along with the
// days' hashes, and it is shown if the menus shown are those the server has now.
let lastFetch = { updated: 0, days: {} };
function noteUpdated(answer) {
  const updated = Number(answer?.updated);
  if (!updated || !answer.days) return;
  // Days whose menus changed since are fetched again for the weeks (see weekPage), and saved.
  const changed = Object.keys(lastFetch.days).filter((day) => lastFetch.days[day] !== answer.days[day]);
  lastFetch = { updated, days: answer.days };
  for (const day of changed) weekPages.delete(day);
  // Not before the menus shown are current: sw.js still needs its copy of them (see checkMenus).
  if (changed.length && answer.days[body.dataset.date] === body.dataset.hash) saveDays();
  showUpdated();
}
function showUpdated() {
  const { updated, days } = lastFetch;
  if (!updated || days[body.dataset.date] !== body.dataset.hash) return;
  const [year, month, day] = isoDate(updated * 1000).split('-');
  const time = `${day}.${month}.${year} ${clockFormat.format(updated * 1000)}`;
  const line = document.querySelector('.footer-inner > span');
  setText(line, 'updated');
  for (const span of line.querySelectorAll('[lang]')) {
    span.textContent = span.textContent.replace('%[1]s', time).replace('%[2]s', updated);
  }
}

let usedAt = 0; // when the visitor last touched the page, or pressed a key
let usedClock = Date.now(); // the same by the clock, which goes on while a phone sleeps
for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
  window.addEventListener(type, () => {
    usedAt = performance.now();
    usedClock = Date.now();
  }, { capture: true, passive: true });
}
setInterval(() => probe(false), PROBE_EVERY);
document.addEventListener('visibilitychange', () => probe(true, true));
window.addEventListener('online', () => probe(true));
window.addEventListener('offline', () => setConnection('offline'));
navigator.serviceWorker?.addEventListener('message', (e) => setConnection(e.data?.connection));
// Messages from sw.js otherwise wait for DOMContentLoaded.
navigator.serviceWorker?.startMessages?.();

function keepOffline() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => { /* no offline copies, nothing else changes */ });
  // A worker still running may know it is offline already. That it was online is no news: it
  // may have been, before the connection went.
  askWorker({ connection: true }).then((state) => { if (state === 'offline') setConnection(state); });
  askWorker({ known: true }).then(noteUpdated);
  // A saved page saves the days once the check finds the server (see checkSaved).
  if (!checkSaved()) saveDays();
}
