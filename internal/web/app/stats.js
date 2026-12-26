// ---------- anonymous usage report ----------
//
// Once a day (Zurich time) per browser, the page tells the server which features are on, so
// the operator sees what is used. Only whether each is on, never its contents: whether
// allergens are hidden, not which (that would be health data); whether dishes are sorted by
// goals, not by which (low salt, say, could hint at one's health); how many canteens and dishes
// are starred, in ranges, not which. With it go how often a few things were done since the last
// report, in ranges, where in this script the last error happened (see countUse in base.js), and
// whether this is a phone or a computer (see device). No identifier is sent, and the server only
// adds the report to the day's totals (see internal/stats). It is sent only when the server asks for reports (data-stats), and
// never when the visitor turned the setting off, or the browser asks sites not to track
// (Global Privacy Control, Do Not Track). The day of the last report is kept in its own
// localStorage key, apart from the settings; without storage, no report is sent, so a
// browser that can't remember it never counts twice.
//
// Before the server counts a report, the browser solves a puzzle it sets (see
// internal/stats/puzzle.go), in a worker (static/pow.js), so the page never waits for it:
// about a second on an average phone. A puzzle harder than POW_MAX_BITS, or one not solved
// within POW_TIME, means no report that day, so that however many reports someone sends to
// make the puzzle harder, no phone works long on it. When the page goes out of view or the
// server can't be reached, the report is tried again the next time the site opens.
const POW_MAX_BITS = 23; // the hardest the server sets (stats.MaxBits)
const POW_TIME = 10000;

async function sendStats() {
  if (body.dataset.stats !== 'on' || settings.stats === false || offlineNow()) return;
  if (navigator.globalPrivacyControl === true || navigator.doNotTrack === '1') return;
  if (typeof navigator.sendBeacon !== 'function') return;
  const today = zurichDate();
  try {
    if (localStorage.getItem(STATS_KEY) === today) return;
    localStorage.setItem(STATS_KEY, today);
  } catch {
    return;
  }
  const yesNo = (on) => (on ? 'yes' : 'no');
  // A count in ranges (Fields in internal/stats), never the exact number above 2.
  const amount = (n) => (n <= 2 ? String(n) : n <= 5 ? '3-5' : n <= 10 ? '6-10' : '11+');
  let counts = {};
  try { counts = JSON.parse(localStorage.getItem(COUNTS_KEY) || '{}') || {}; } catch { /* none */ }
  const counted = (name) => amount(Math.max(0, Number(counts[name]) || 0));
  const report = {
    v: 4,
    device: device(),
    app: yesNo(runsAsApp),
    lang: language(),
    theme: ['light', 'dark'].includes(settings.theme) ? settings.theme : 'system',
    price: priceGroup(),
    diet: ['vegetarian', 'vegan'].includes(settings.diet) ? settings.diet : 'all',
    allergens: yesNo(settings.hide.length > 0),
    campuses: yesNo(settings.campuses.length > 0),
    favourites: amount(settings.fav.length),
    stars: amount(settings.star.length),
    near: yesNo(settings.near === true),
    open: yesNo(settings.open === true),
    budget: yesNo(hasBudget()),
    goals: yesNo(settings.goals.length > 0),
    search: yesNo(settings.search === true),
    openAll: yesNo(settings.openAll === true),
    noFooter: yesNo(settings.noFooter === true),
    informatiker: yesNo(mode() === 'informatiker'),
    protein: yesNo(settings.protein === true),
    hideNutrition: yesNo(settings.hideNutrition === true),
    news: yesNo(settings.news !== false),
    weeks: counted('weeks'),
    shares: counted('shares'),
    sharedOpens: counted('sharedOpens'),
    upcomingOpens: counted('upcomingOpens'),
    starsAdded: counted('starsAdded'),
    offline: counted('offline'),
    errors: counted('errors'),
    error: typeof counts.error === 'string' && counts.errors > 0 ? counts.error.slice(0, 40) : '',
  };
  let outcome = 'again';
  try {
    outcome = await solveAndSend(report);
  } catch { /* offline, say: next time */ }
  if (outcome === 'again') {
    try { localStorage.removeItem(STATS_KEY); } catch { /* tried again tomorrow */ }
  }
  // Sent: what was counted since is kept for the next report.
  if (outcome === 'sent') forgetCounted(counts);
}

// device tells a phone from a computer by the screen's shape alone, not by what the browser says
// it is: a phone's is long and narrow, and upright (iPhones 16:9 and longer, Android's mostly
// 20:9), a computer's lies flat, and a tablet's is wider (4:3 to 16:10), so it counts as a
// computer. A phone held sideways: iPhones still give the screen as upright, the others say it
// is turned.
const PHONE_SHAPE = 1.65;
function device() {
  const { width, height, orientation } = window.screen;
  const upright = height > width || Math.abs(orientation?.angle ?? 0) % 180 === 90;
  return upright && Math.max(width, height) / Math.min(width, height) > PHONE_SHAPE ? 'phone' : 'computer';
}

// forgetCounted takes what a report sent off the counts.
function forgetCounted(sent) {
  try {
    const counts = JSON.parse(localStorage.getItem(COUNTS_KEY) || '{}') || {};
    for (const [name, n] of Object.entries(sent)) {
      if (name === 'error') continue;
      counts[name] = (Number(counts[name]) || 0) - (Number(n) || 0);
      if (counts[name] <= 0) delete counts[name];
    }
    if (!counts.errors) delete counts.error;
    localStorage.setItem(COUNTS_KEY, JSON.stringify(counts));
  } catch { /* sent again next time */ }
}

// solveAndSend asks for a puzzle, solves it and sends the report with the solution. It returns
// 'sent', 'skip' (no report today) or 'again' (the next time the site opens).
async function solveAndSend(report) {
  const response = await fetch('/api/stats/challenge', { cache: 'no-store' });
  if (!response.ok) return 'again';
  const { c, bits } = await response.json();
  if (typeof c !== 'string' || !Number.isInteger(bits) || bits < 0) return 'again';
  if (bits > POW_MAX_BITS || !crypto.subtle) return 'skip';
  const seed = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(c)));
  const nonce = await solvePuzzle(seed, bits);
  if (nonce === undefined) return 'again'; // the page went out of view
  if (nonce === null) return 'skip';
  const body = new Blob([JSON.stringify({ ...report, c, n: nonce })], { type: 'application/json' });
  return navigator.sendBeacon('/api/stats', body) ? 'sent' : 'again';
}

// solvePuzzle has static/pow.js find the nonce, in a worker. It gives the nonce, null when
// there was no time for it (or no worker), or undefined when the page went out of view, which
// stops the work.
function solvePuzzle(seed, bits) {
  return new Promise((resolve) => {
    let worker;
    try {
      worker = new Worker(`/static/pow.js?v=${versionOf(document)}`);
    } catch {
      resolve(null);
      return;
    }
    const hidden = () => { if (document.visibilityState === 'hidden') done(undefined); };
    const timer = setTimeout(() => done(null), POW_TIME + 1000); // in case the worker hangs
    function done(nonce) {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', hidden);
      worker.terminate();
      resolve(nonce);
    }
    worker.addEventListener('message', (e) => done(typeof e.data?.nonce === 'string' ? e.data.nonce : null));
    worker.addEventListener('error', () => done(null));
    document.addEventListener('visibilitychange', hidden);
    worker.postMessage({ seed, bits, until: Date.now() + POW_TIME });
  });
}
