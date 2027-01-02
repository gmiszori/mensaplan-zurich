// Mensaplan Zürich in the browser.
//
// The server renders the same page for everyone: every menu of the day, every text in English
// and German. The visitor's settings live in localStorage ("mp"); the only thing that leaves
// the browser is the anonymous daily usage report (see sendStats), which says which features
// are on, never what is chosen in them. This script:
//   1. applies them when the page loads (boot.js has already set language and theme): prices,
//      filters, budget, favourite (or nearest) canteens first, starred dishes marked and first,
//   2. filters instantly (search, lunch/dinner, and the diet, campus, allergen and "open now"
//      settings) by hiding elements,
//   3. opens one dish at a time, animated, centred on screen, with its photo large,
//   4. applies settings the moment they change and saves them,
//   5. lets sw.js keep every day the picker offers for use offline.

// Whether the server can be reached, as sw.js tells (see the connection, further down):
// 'online', 'offline' or 'unknown'. Offline also when the device says so.
let connection = 'unknown';
const offlineNow = () => navigator.onLine === false || connection === 'offline';

// The time and the date in Zurich (see zurichClock and isoDate). Making one of these takes longer
// than using it many times, so they are made once.
const clockFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const dateFormat = new Intl.DateTimeFormat('en', {
  timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit',
});

const body = document.body;
const root = document.documentElement;
const allTexts = JSON.parse(body.dataset.texts || '{}'); // {en: {...}, de: {...}}
const grid = document.getElementById('canteens');
const topbar = document.getElementById('topbar');
const searchInput = document.getElementById('search');
// The day's canteens, and whether the day is today; both change when another day is picked
// (see switchDay). Today is decided here rather than by the server, because a page saved for
// offline use (sw.js) may be shown on a later day.
let cards = [...document.querySelectorAll('.canteen')];
let shownOn = zurichDate(); // the date when the day was put in the page (see leavePastDay)
let isToday = body.dataset.date === shownOn;
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// ---------- the settings, kept in this browser only ----------

// The settings carry their format's version, settings.v. A visitor's saved settings may be
// from any earlier version, so on load they are brought up to date one step at a time,
// never thrown away. To change the format: add a step to MIGRATIONS and raise
// SETTINGS_VERSION. boot.js reads lang and theme before this runs, so those two keep their
// meaning in every version.
const SETTINGS_VERSION = 3;
const MIGRATIONS = {
  // 0, settings saved before they had a version: the same format as version 1, which added
  // the nutrition setting (off unless set).
  0: (s) => s,
  // 1: the "always show nutrition" setting is gone.
  1: (s) => {
    delete s.nutrition;
    return s;
  },
  // 2: "Cheapest first" became one of the goals (see goals.js).
  2: (s) => {
    if (s.cheapest === true) s.goals = ['price'];
    delete s.cheapest;
    return s;
  },
};

let savedSettings = null; // the settings' text in localStorage, as this tab last read or saved it (see followTabs)
function readSettings() {
  let parsed = {};
  try {
    savedSettings = localStorage.getItem('mp');
    parsed = JSON.parse(savedSettings || '{}');
  } catch { /* storage unavailable or broken: defaults */ }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = {};
  // Settings from a newer version (after a rollback) are kept as they are: this version
  // uses what it knows and ignores the rest.
  for (let v = Number.isInteger(parsed.v) && parsed.v > 0 ? parsed.v : 0; v < SETTINGS_VERSION; v++) {
    parsed = MIGRATIONS[v](parsed);
    parsed.v = v + 1;
  }
  return parsed;
}

function saveSettings() {
  storeSettings();
  // Sent to the visitor's other devices, if this one is in a sync chain. Before sync.js has
  // started, nothing is: it finds the change itself then (see noteSettingsChange).
  try { noteSettingsChange(); } catch { /* not started yet */ }
}

// storeSettings saves the settings without syncing them: for those that came from a sync.
function storeSettings() {
  const text = JSON.stringify(settings);
  try {
    localStorage.setItem('mp', text);
    savedSettings = text;
  } catch { /* not saved, still applied */ }
}

const settings = readSettings();
const stringsIn = (list) => (Array.isArray(list) ? list.filter((value) => typeof value === 'string') : []);
// cleanSettings leaves in saved settings only what the rest of this script can work with.
function cleanSettings(s) {
  for (const key of ['campuses', 'hide', 'fav', 'star']) s[key] = stringsIn(s[key]);
  s.goals = cleanGoals(s.goals);
  // The language is saved only once the visitor picks one; until then it follows the browser
  // (boot.js has set <html lang> to it), so other settings don't save it in passing.
  if (s.lang !== 'de' && s.lang !== 'en') delete s.lang;
  return s;
}
// What the dishes can be sorted by (see goals.js): the place of the value in data-portion (see
// nutrients in page.go), or the price; whether less of it is better; and the text for a value.
const GOALS = {
  price: { less: true },
  protein: { at: 6, text: 'goalProteinValue' },
  lessEnergy: { at: 0, less: true, text: 'goalEnergyValue' },
  moreEnergy: { at: 0, text: 'goalEnergyValue' },
  fat: { at: 1, less: true, text: 'goalFatValue' },
  carbs: { at: 3, less: true, text: 'goalCarbsValue' },
  sugar: { at: 4, less: true, text: 'goalSugarValue' },
  salt: { at: 7, less: true, text: 'goalSaltValue' },
  // Only for the search ("high fat"), not in the settings:
  lessProtein: { at: 6, less: true, text: 'goalProteinValue', searched: true },
  moreFat: { at: 1, text: 'goalFatValue', searched: true },
  lessSatFat: { at: 2, less: true, text: 'goalSatFatValue', searched: true },
  moreCarbs: { at: 3, text: 'goalCarbsValue', searched: true },
  moreSugar: { at: 4, text: 'goalSugarValue', searched: true },
  moreSalt: { at: 7, text: 'goalSaltValue', searched: true },
  lessFibre: { at: 5, less: true, text: 'goalFibreValue', searched: true },
  moreFibre: { at: 5, text: 'goalFibreValue', searched: true },
};
const MAX_GOALS = 2;
// Those this version knows, each once, however the list came here.
const cleanGoals = (list) => (Array.isArray(list)
  ? list.filter((goal, i) => typeof goal === 'string' && Object.hasOwn(GOALS, goal) && !GOALS[goal].searched && list.indexOf(goal) === i).slice(0, MAX_GOALS) : []);
cleanSettings(settings);
const browserLang = root.lang === 'de' ? 'de' : 'en';
const language = () => settings.lang || browserLang;

// A mode is a hidden variant of the page (see modes in i18n.go), which the visitor has to
// find: some texts change, and the dish photos show as ASCII art. Like the language, it is
// kept in the settings and never sent to the server; boot.js sets <html data-mode> before
// anything is drawn. '' is the page without a mode.
const MODES = ['informatiker'];
const mode = () => (MODES.includes(settings.mode) ? settings.mode : '');
// The Informatiker mode writes umlauts as ae, oe and ue (see nerdText).
const UMLAUTS = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue' };
const asciiUmlauts = (s) => s.replace(/[äöüÄÖÜ]/g, (c) => UMLAUTS[c]);

// ---------- what the visitor did, for the usage report ----------

// A few things the visitor does are counted since the browser's last usage report, in their own
// localStorage key, and sent with the next one in ranges (see sendStats): that a week was
// opened, never which. Nothing is counted when no report would be sent.
const COUNTS_KEY = 'mp-counts';
const counting = () => body.dataset.stats === 'on' && settings.stats !== false
  && navigator.globalPrivacyControl !== true && navigator.doNotTrack !== '1';
function countUse(name, error = '') {
  if (!counting()) return;
  try {
    const counts = JSON.parse(localStorage.getItem(COUNTS_KEY) || '{}');
    counts[name] = (Number(counts[name]) || 0) + 1;
    if (error) counts.error = error;
    localStorage.setItem(COUNTS_KEY, JSON.stringify(counts));
  } catch { /* not counted */ }
}

// Script errors are counted, with where the last one happened: the part of app.js and the line
// in it (from APP_PARTS, which the server writes at the top of app.js, see appCode in code.go).
// Never the error's message, which may hold text of the page. Only errors of this script count:
// not those of a browser extension, nor a request that failed, offline, which is no fault of it.
function errorPlace(error) {
  const at = String(error?.stack || '').match(/\/static\/app\.js[^\s:)]*:(\d+):\d+/);
  if (!at) return '';
  const line = Number(at[1]);
  let place = '';
  for (const [part, start] of APP_PARTS) if (start <= line) place = `${part}:${line - start + 1}`;
  return place;
}
function noteError(error) {
  if (error?.name === 'AbortError' || (error?.name === 'TypeError' && /fetch|load failed|network/i.test(error.message))) return;
  const place = errorPlace(error);
  if (place) countUse('errors', place);
}
window.addEventListener('error', (e) => noteError(e.error));
window.addEventListener('unhandledrejection', (e) => noteError(e.reason));
