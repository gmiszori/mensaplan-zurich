// ---------- the top bar ----------
//
// The bar follows the page: scrolling down pushes it up and out of the screen by as much as
// the page moves, scrolling up pulls it back in the same way. Where the scrolling stops, it
// stays, partly out if need be. It is all the way in at the top of the page and while the
// search has the keyboard, and keeps still while a dish opens (that scrolls the page itself).
//
// The browser moves it, with the page and as smoothly, by CSS alone (.bar-track in app.css).
// The bar has a place on the page, barPlace, and scrolls with it like everything else, but goes
// no further out of the window than its height and no further in than the window's top:
//   - .bar-run, a box from that place to the end of the page, sticks to the window's top as long
//     as the window is above the place: it can't go further down, as the page ends below it.
//   - .bar-place at its top, which holds the bar, sticks its own height above the window's top
//     (and a little more in Safari on iPhones, see CLOCK).
// While the page goes on in one direction, nothing else is needed. Only when it turns around
// after the bar was all the way in or out does the bar need a new place, right beside the
// window; it also gets it as soon as the page rests, so it is usually there before.
//
// With every dish open, the canteens' titles stick under the bar in the same way (placeHeads).

const clampedY = () => {
  // The bounce past either end on iPhones scrolls too; it counts as being at that end.
  const max = document.documentElement.scrollHeight - window.innerHeight;
  return Math.min(Math.max(window.scrollY, 0), Math.max(max, 0));
};
const between = (low, value, high) => Math.min(Math.max(value, low), high);
const barTrack = document.getElementById('bar-track');
let lastY = clampedY();
let shift = 0; // how far the bar is pushed up, from 0 to furthestOut()
let barPlace = 0; // the bar's place: how far down the page its top is
let barHeld = false; // the bar keeps still instead of scrolling with the page

// The bar's height is kept in barHeight, updated whenever it changes, rather than measured
// each time: measuring right after the menus changed (a day switched in) would make the
// browser lay out the page just for that.
let barHeight = topbar.getBoundingClientRect().height; // exact: whole pixels would move the page a little

// Since iOS 26, iPhones show the page behind the clock as well, above the window's top: in Safari
// and in the app on the home screen, held upright (iPads in the app, either way). The bar goes
// out past that, or its title would stay there. 68px is the most there is, on the iPhone Air;
// the page can't ask. Nor does the app name its version, so what came with iOS 26 tells it
// (animations that follow the scrolling). Only iPhones and iPads know navigator.standalone.
const CLOCK = 68;
const isIPhone = /iPhone/.test(navigator.userAgent);
const behindClock = (navigator.standalone === true || (navigator.standalone === false && isIPhone && / Version\//.test(navigator.userAgent)))
  && CSS.supports('animation-timeline', 'scroll()');
const upright = matchMedia('(orientation: portrait)');
const furthestOut = () => barHeight + (behindClock && (upright.matches || !isIPhone) ? CLOCK : 0);

// setShift pushes the bar up by px, and has it go on from there with the page.
function setShift(px) {
  shift = px; // exact, so slow scrolling adds up
  barHeld = false;
  barPlace = Math.max(0, clampedY() - px);
  drawBar();
}

// holdBar has the bar keep still, pushed up by px, however the page scrolls, until setShift.
function holdBar(px = shift) {
  if (barHeld && px === shift) return;
  shift = px;
  barHeld = true;
  barPlace = 0;
  drawBar();
}

function drawBar() {
  if (barAway && shift < barHeight) setAway(false); // it comes in
  placeHeads();
  const out = barHeld ? Math.round(shift) : furthestOut(); // the furthest out it goes
  root.style.setProperty('--bar-height', `${barHeight}px`);
  root.style.setProperty('--bar-out', `${out}px`);
  barTrack.style.setProperty('--bar-place', `${barPlace}px`);
  root.toggleAttribute('data-bar-held', barHeld);
  barTrack.toggleAttribute('data-placed', true);
}

// placeHeads tells the canteens' titles, with every dish open, where the bar's place is. Each
// title has a track over its whole canteen, and in it a box that sticks under the bar as long
// as the window is above the bar's place, but goes no further down than the bar does: it is
// as tall as what is left of the track from there (--head-floor). The title sticks in that box
// to the window's top. As it isn't in the page's flow then, its canteen keeps its room.
function placeHeads() {
  if (!root.hasAttribute('data-open-all')) return;
  const y = window.scrollY;
  const measured = cards.map((card) => {
    const track = card.querySelector('.head-track');
    const height = track?.querySelector('.canteen-head').getBoundingClientRect().height;
    if (!height) return null;
    const box = track.getBoundingClientRect();
    return [card, height, box.top + y, box.height];
  });
  for (const found of measured) {
    if (!found) continue; // not shown now
    const [card, height, top, length] = found;
    const floor = barHeld ? length : between(0, barPlace + barHeight - 1 - top, length);
    set(card, '--head-height', `${height}px`);
    set(card, '--head-floor', `${floor}px`);
  }
  function set(card, name, value) {
    if (card.style.getPropertyValue(name) !== value) card.style.setProperty(name, value);
  }
}
// A photo that arrives or a title that wraps moves what is below it.
let headsTimer = 0;
const headsChanged = new ResizeObserver(() => {
  cancelAnimationFrame(headsTimer);
  headsTimer = requestAnimationFrame(placeHeads);
});
// watchHeads follows the canteens there are now, or none unless every dish is open.
function watchHeads() {
  headsChanged.disconnect();
  if (!root.hasAttribute('data-open-all')) return;
  for (const card of cards) {
    headsChanged.observe(card);
    const head = card.querySelector('.canteen-head');
    if (head) headsChanged.observe(head);
  }
}

// keepBar has the bar stay where it is after the page scrolled by itself, to keep something in
// its place on the screen while what is above it changed (a starred dish, say): the scrolling
// isn't the visitor's, nor is what is still reported of it a moment later.
// At the very top of the page the bar can't be out. So a bar that is keeps the page from going
// up there: a canteen starred far down, now the first, then stands at the window's top. That is
// the bar's height from the page's top, not enough for it to be past the clock as well (see
// CLOCK): it is hidden there (barAway) until the visitor scrolls up.
const KEEP = 150;
let keptOut = 0;
let keptTimer = 0;
let barAway = false;
function keepBar() {
  keptOut = barAway ? furthestOut() : shift;
  const least = Math.ceil(Math.min(keptOut, barHeight));
  if (window.scrollY < least) window.scrollTo({ top: least, behavior: 'instant' });
  clearTimeout(keptTimer);
  keptTimer = setTimeout(() => { keptTimer = 0; }, KEEP);
  stayPut();
}
function stayPut() {
  lastY = clampedY();
  if (barHeld) return;
  setShift(Math.min(keptOut, lastY));
  setAway(shift >= barHeight && shift < keptOut);
}
function setAway(away) {
  barAway = away;
  root.toggleAttribute('data-bar-away', away);
}

// releaseBar has the bar go on with the page from where both are now, once a dish has opened:
// the last of its scrolling is only reported afterwards, and isn't the visitor's.
function releaseBar() {
  lastY = clampedY();
  restSoon();
}

window.addEventListener('scroll', () => {
  const y = clampedY();
  const dy = y - lastY;
  lastY = y;
  restSoon();
  if (animating) return;
  if (document.activeElement === searchInput) {
    holdBar(0);
    return;
  }
  if (keptTimer) {
    stayPut();
    return;
  }
  if (barAway && (dy < 0 || shift + dy >= furthestOut())) setAway(false);
  // Never further out than the page has scrolled, so it is all the way in at the top.
  const next = Math.min(between(0, shift + dy, furthestOut()), y);
  const there = between(0, y - barPlace, furthestOut()); // how far out the browser has it
  // Already right, but for the rounding of its place: nothing to do.
  if (!barHeld && Math.abs(there - next) <= 1) shift = there;
  else setShift(next);
}, { passive: true });

// Once the page rests, the bar gets the place from which it can go either way.
const BAR_REST = 120;
let restTimer = 0;
function restSoon() {
  clearTimeout(restTimer);
  restTimer = setTimeout(() => {
    if (animating || document.activeElement === searchInput) return;
    if (barHeld || Math.abs(barPlace - Math.max(0, lastY - shift)) >= 0.5) setShift(Math.min(shift, lastY));
  }, BAR_REST);
}

searchInput.addEventListener('focus', () => holdBar());
searchInput.addEventListener('blur', restSoon);

new ResizeObserver(([entry]) => {
  barHeight = entry.borderBoxSize?.[0]?.blockSize ?? topbar.getBoundingClientRect().height;
  setShift(Math.min(shift, furthestOut()));
}).observe(topbar, { box: 'border-box' }); // its whole height, padding included
upright.addEventListener('change', () => setShift(Math.min(shift, furthestOut())));

// The day picker shows today with a dot and the days before it greyed out, by the visitor's
// clock, so a page saved days ago still shows them right.
function markCalendar() {
  const today = zurichDate();
  for (const cell of document.querySelectorAll('.cal td[data-date]')) {
    cell.classList.toggle('today', cell.dataset.date === today);
    cell.classList.toggle('past', cell.dataset.date < today);
  }
  markUnmatchedDays();
}
