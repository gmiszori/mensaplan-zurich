// ---------- the floating buttons on phones ----------
//
// While the keyboard is open, they are away (html[data-typing], see app.css): an iPhone doesn't make
// the page's window smaller for it but pushes the window up and down behind it, and the buttons,
// fixed to that, go under the keyboard and back out. They return once it is gone (watchKeyboard).
//
// iOS sometimes draws what is fixed to the window (the day picker, "Back to today") where it was
// for another window: far too high, after the keyboard closed or the page scrolled by itself, and
// it stays there. Known bugs of WebKit's: https://bugs.webkit.org/show_bug.cgi?id=300523 and
// 297779. The page can't always tell, as the places it is told are the right ones. So once things
// have come to rest, the buttons are taken out of the page and put back at once, which has iOS
// place them anew. Nothing of it shows, as nothing is drawn in between.

const DOCK_REST = 250; // after the last scroll, or the keyboard, which slides away
const docks = document.querySelectorAll('.when-dock, .today-dock');
// Only iPhones and iPads know navigator.standalone.
const placesDocksWrong = 'standalone' in navigator;
let dockTimer;

const typing = () => document.activeElement?.matches('input:not([type="checkbox"], [type="range"])') ?? false;

function placeDocks(nudge) {
  // Not while the keyboard is open, two fingers zoomed in, or the picker is in use.
  if (typing() || (window.visualViewport?.scale ?? 1) !== 1 || !whenPanel.hidden) return;
  // The window itself may still be where the keyboard had pushed it; any scroll puts it right.
  if (nudge && window.visualViewport?.offsetTop > 0) {
    window.scrollBy({ top: 1, behavior: 'instant' });
    window.scrollBy({ top: -1, behavior: 'instant' });
  }
  for (const dock of docks) {
    if (dock.contains(document.activeElement)) continue; // it would lose the focus
    dock.style.display = 'none';
    void dock.offsetHeight; // laid out without it
    dock.style.display = '';
  }
}

if (placesDocksWrong) {
  let nudge = false; // whether one of the causes but scrolling asked: a nudge scrolls, too
  const soon = (scrolled) => {
    nudge ||= !scrolled;
    clearTimeout(dockTimer);
    dockTimer = setTimeout(() => {
      placeDocks(nudge);
      nudge = false;
    }, DOCK_REST);
  };
  window.addEventListener('scroll', () => soon(true), { passive: true });
  window.visualViewport?.addEventListener('resize', () => soon(false));
  document.addEventListener('focusout', () => soon(false));
  document.addEventListener('close', () => soon(false), true); // a sheet; "close" doesn't bubble
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') soon(false);
  });
}

// ---- the keyboard ----

// It comes with a text field that is tapped. Not on a computer, nor with a keyboard of its own on a
// tablet: if the window hasn't become smaller after a while, the buttons come back. Android can put
// it away and leave the field as it is: then the window is as large as before again.
const KEYBOARD_LEAST = 120; // px it takes at least, more than a browser's own bars
const KEYBOARD_WAIT = 1000; // ms until it is there
const byFinger = window.matchMedia('(pointer: coarse)');
function watchKeyboard() {
  const view = window.visualViewport;
  let full = 0; // the window's height without it
  let seen = false;
  let timer;
  const buttonsBack = (after) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      root.removeAttribute('data-typing');
      followScreen();
    }, after);
  };
  document.addEventListener('focusin', () => {
    if (!typing() || !byFinger.matches) return;
    if (!root.hasAttribute('data-typing')) {
      full = view?.height ?? 0;
      seen = false;
    }
    clearTimeout(timer);
    root.toggleAttribute('data-typing', true);
    followScreen();
    if (!isIPhone && !seen) buttonsBack(KEYBOARD_WAIT);
  });
  // A little after it has gone, once the buttons have been placed anew (see placeDocks).
  document.addEventListener('focusout', () => {
    if (root.hasAttribute('data-typing')) buttonsBack(DOCK_REST + 50);
  });
  view?.addEventListener('resize', () => {
    if (!root.hasAttribute('data-typing')) return;
    if (view.height < full - KEYBOARD_LEAST) {
      seen = true;
      if (typing()) clearTimeout(timer);
    } else if (seen || !typing()) {
      buttonsBack(DOCK_REST + 50);
    }
  });
}
watchKeyboard();
