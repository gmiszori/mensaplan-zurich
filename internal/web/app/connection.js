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
  offlineNotice.hidden = true;
  for (const link of dayLinks) offerDay(link, true);
  if (recheck) recheck();
  else saveDays();
}

// probe asks sw.js whether the server can be reached; unless now, only once PROBE_ONLINE_EVERY
// has passed since the last time while online.
let probedAt = 0;
function probe(now) {
  if (document.visibilityState !== 'visible') return;
  if (!now && connection === 'online' && Date.now() - probedAt < PROBE_ONLINE_EVERY) return;
  probedAt = Date.now();
  askWorker({ probe: true }).then(setConnection);
}
setInterval(() => probe(false), PROBE_EVERY);
document.addEventListener('visibilitychange', () => probe(true));
window.addEventListener('online', () => probe(true));
window.addEventListener('offline', () => setConnection('offline'));
navigator.serviceWorker?.addEventListener('message', (e) => setConnection(e.data?.connection));
// Messages from sw.js otherwise wait for DOMContentLoaded, which a script from elsewhere
// (Cloudflare's analytics) holds up while it hangs in flight mode.
navigator.serviceWorker?.startMessages?.();

function keepOffline() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => { /* no offline copies, nothing else changes */ });
  // A worker still running may know it is offline already. That it was online is no news: it
  // may have been, before the connection went.
  askWorker({ connection: true }).then((state) => { if (state === 'offline') setConnection(state); });
  // A saved page saves the days once the check finds the server (see checkSaved).
  if (!checkSaved()) saveDays();
}
