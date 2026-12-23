// ---------- tips for new visitors ----------
//
// Three tips, each shown until dismissed and then never again:
//   - install: on a phone or tablet, from the first visit on, a card to add the site to the home
//     screen (not where it runs from there already). It goes before the others: Safari, and
//     every other browser on an iPhone or iPad (they share its engine and its tracking
//     prevention), deletes what a site saved after 7 days without a visit, but not what an app
//     on the home screen saved. And such an app starts empty, as it doesn't share what the
//     browser saved, so what was chosen there before would have to be chosen again;
//   - welcome: on the first visit (on a phone, once the card above is closed, or in the app), a
//     card above the menus to choose the diet and campuses, the settings that change the most
//     (the same as in the settings sheet);
//   - fav: a callout under a canteen's name, pointing at its star: favourite canteens come
//     first (not if there is a favourite already); once, dismissed or not. On the welcome's
//     day, it grows in when a dish is opened, in that dish's canteen, but only where nothing
//     has to move for it: the canteen's name below the top bar (which may come back), and the
//     dish still on screen once the tip has pushed it down; the page never scrolls for it.
//     Otherwise, on a later day, it shows under the first canteen as the page opens.
// But for the welcome after the install card, only one shows a day.
// On a computer, the welcome shows in a window in the middle of the screen, over the menus;
// Escape and a click outside it are "Later". Not on a page opened for a shared dish: the dish
// comes first.
// "Later" hides a card until the next day, when it shows again; its close button and its own
// button dismiss it for good.
// What was shown is kept in this browser only, in localStorage "mp-tips": the tips dismissed
// (done), and the day the last tip was shown and which (shown, which; which is "" after
// "Later"). A visitor from before the tips existed (one with settings, a sync chain or a usage
// report sent in this browser) isn't welcomed or told about favourites, but may still be offered
// the home screen. That one is done for good where the site runs from the home screen already,
// or can't be added to it (not a phone or tablet).

const TIPS_KEY = 'mp-tips';
const welcomeTip = document.getElementById('tip-welcome');
const installTip = document.getElementById('tip-install');
const tipWindow = document.getElementById('tip-window');
const tipInWindow = window.matchMedia('(min-width: 900px)'); // a computer, as in app.css

const tips = (() => {
  let t = null;
  try { t = JSON.parse(localStorage.getItem(TIPS_KEY)); } catch { /* none */ }
  if (!t || !Array.isArray(t.done)) {
    t = { done: [], shown: '', which: '' };
    if (['mp', 'mp-sync', 'mp-stats'].some((key) => localStorage.getItem(key) !== null)) {
      t.done.push('welcome', 'fav'); // a visitor from before
    }
  }
  return t;
})();

if ((runsAsApp || !(isIOS || isAndroid)) && !tips.done.includes('install')) tips.done.push('install');

function saveTips() {
  try { localStorage.setItem(TIPS_KEY, JSON.stringify(tips)); } catch { /* shown again */ }
}

const tipDone = (name) => tips.done.includes(name);
// A tip shows if not dismissed, and no other was shown today (it shows again on reloading).
const tipAllowed = (name) => !tipDone(name) && (tips.shown !== zurichDate() || tips.which === name);

function shownTip(name) {
  tips.shown = zurichDate();
  tips.which = name;
  saveTips();
}

// laterTip hides a card for today: no tip shows again until tomorrow, and then this one.
function laterTip(el) {
  tips.shown = zurichDate();
  tips.which = '';
  saveTips();
  el.hidden = true;
}

function dismissTip(name, el) {
  if (!tipDone(name)) tips.done.push(name);
  saveTips();
  if (el.matches('.tip')) el.hidden = true;
  else el.remove();
}

// ---- welcome ----

// The chips mirror the settings sheet's buttons: pressing one presses its twin there, which
// saves and applies the setting.
function showWelcomeChoices() {
  for (const group of welcomeTip.querySelectorAll('[data-tip-setting]')) {
    const twin = dialog.querySelector(`[data-setting="${group.dataset.tipSetting}"]`);
    for (const chip of group.querySelectorAll('button')) {
      chip.setAttribute('aria-pressed', twin.querySelector(`button[value="${CSS.escape(chip.value)}"]`)?.getAttribute('aria-pressed') ?? 'false');
    }
  }
}

welcomeTip.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-tip-setting] button');
  if (chip) {
    const key = chip.closest('[data-tip-setting]').dataset.tipSetting;
    dialog.querySelector(`[data-setting="${key}"] button[value="${CSS.escape(chip.value)}"]`)?.click();
    showWelcomeChoices();
    return;
  }
  if (e.target.closest('[data-tip-later]')) closeWelcome(() => laterTip(welcomeTip));
  else if (e.target.closest('[data-tip-close]')) closeWelcome(() => dismissTip('welcome', welcomeTip));
});

// closeWelcome closes the window the welcome is in, if it is in one, then calls then.
let welcomeAnswered = false;
async function closeWelcome(then) {
  welcomeAnswered = true;
  if (tipWindow.open) await closeSheet(tipWindow);
  then();
}

// Escape and a click outside the window are "Later". The window has no close button of its
// own: the card's is in it.
closesSheet(tipWindow);
tipWindow.addEventListener('close', () => {
  if (!welcomeAnswered) laterTip(welcomeTip);
});

function showWelcome() {
  showWelcomeChoices();
  welcomeTip.hidden = false;
  if (tipInWindow.matches && !new URLSearchParams(location.search).has('dish')) {
    tipWindow.append(welcomeTip);
    openSheet(tipWindow);
  }
}

// ---- favourite canteens ----

// favTipOnDish: the welcome's day, on which the favourites' tip waits for a dish to be opened.
let favTipOnDish = false;

// addFavTip puts the favourites' tip under card's name, its arrow under the star, and marks it
// done (once, dismissed or not).
function addFavTip(card) {
  const tip = document.getElementById('tip-fav').content.firstElementChild.cloneNode(true);
  card.querySelector('.head-track').after(tip);
  pointFavTip();
  tips.done.push('fav');
  saveTips();
  tip.querySelector('[data-tip-close]').addEventListener('click', () => dismissTip('fav', tip));
  return tip;
}

// pointFavTip puts the arrow under the star. While the menus are still hidden, neither has a
// place: it is called again once they show (see start.js).
function pointFavTip() {
  const tip = document.querySelector('.tip-fav');
  const star = tip?.closest('.canteen').querySelector('[data-favourite]').getBoundingClientRect();
  if (star?.width > 0) tip.style.setProperty('--arrow-x', `${star.left + star.width / 2 - tip.getBoundingClientRect().left}px`);
}

// afterDishOpened is called by toggleDish once a dish has opened.
function afterDishOpened(details) {
  if (!favTipOnDish || tipDone('fav') || settings.fav.length > 0) return;
  const card = details.closest('.canteen');
  const head = card.querySelector('.canteen-head');
  // Measured with the tip in place, before anything is drawn: below the name, it moves
  // nothing above it (nor does the browser scroll to keep the dish in place: its scroll
  // anchor is the name or something above).
  const tip = addFavTip(card);
  const below = topbar.offsetHeight; // the top bar may come back over the page's top
  const dish = details.getBoundingClientRect();
  const fits = head.getBoundingClientRect().top >= below
    && dish.top + Math.min(dish.height, window.innerHeight / 2) <= window.innerHeight;
  if (!fits) {
    tip.remove();
    tips.done = tips.done.filter((name) => name !== 'fav');
    saveTips();
    return;
  }
  favTipOnDish = false;
  if (reduceMotion.matches) return;
  // It grows in, pushing the dish down gently.
  const style = getComputedStyle(tip);
  const open = { height: `${tip.offsetHeight}px`, marginTop: style.marginTop, marginBottom: style.marginBottom, paddingTop: style.paddingTop, paddingBottom: style.paddingBottom, opacity: 1 };
  const closed = { height: '0px', marginTop: '0px', marginBottom: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0 };
  tip.style.overflow = 'hidden';
  tip.animate([closed, open], { duration: 300, easing: 'cubic-bezier(0.2, 0, 0, 1)' }).finished
    .finally(() => { tip.style.overflow = ''; });
}

// Making a canteen a favourite is what the tip asked for: it goes.
grid.addEventListener('click', (e) => {
  if (e.target.closest('[data-favourite]')) document.querySelector('.tip-fav')?.remove();
});

// ---- installing ----

function showInstallTip() {
  // Every browser on an iPhone or iPad deletes what a site saved (see above); the card names
  // Safari only in Safari. Android's don't, so there it only says what else the app is good for.
  const inSafari = / Version\/.* Safari\//.test(navigator.userAgent) && !/(OPT|DuckDuckGo|Ddg|YaBrowser)\//.test(navigator.userAgent);
  const browser = !isIOS ? 'android' : inSafari ? 'safari' : 'ios';
  for (const text of installTip.querySelectorAll('[data-browser]')) text.hidden = text.dataset.browser !== browser;
  installTip.querySelector('[data-guide]').hidden = installPrompt !== null;
  installTip.querySelector('[data-prompt]').hidden = installPrompt === null;
}

installTip.addEventListener('click', (e) => {
  if (e.target.closest('[data-tip-install]')) {
    document.getElementById('app-install').click(); // the settings' button: the guide, or the browser's own dialog
    dismissTip('install', installTip);
    return;
  }
  if (e.target.closest('[data-tip-later]')) laterTip(installTip);
  else if (e.target.closest('[data-tip-close]')) {
    // It stays in the browser, then: a new visitor chooses what to see here.
    dismissTip('install', installTip);
    if (!tipDone('welcome')) welcomeToday();
  }
});
window.addEventListener('appinstalled', () => dismissTip('install', installTip));
window.addEventListener('beforeinstallprompt', showInstallTip);

function welcomeToday() {
  showWelcome();
  shownTip('welcome');
  favTipOnDish = true;
}

// Shows the tip of the day, if there is one: called once the page is set up.
function showTips() {
  saveTips();
  if (tipAllowed('install')) {
    showInstallTip();
    installTip.hidden = false;
    shownTip('install');
  } else if (tipAllowed('welcome')) {
    welcomeToday();
  } else if (tipAllowed('fav') && settings.fav.length === 0) {
    const card = cards.find((c) => !c.hidden);
    if (card) {
      addFavTip(card);
      shownTip('fav');
    }
  }
}
