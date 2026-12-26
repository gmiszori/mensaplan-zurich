// ---------- sharing a dish ----------
//
// An opened dish has a Share button beside its star, as lunch is planned in group chats. It
// shares the dish's name, its canteen, the day and the meal, with a link to that dish on that
// day (/?day=...&meal=...&dish=<id>#<canteen>, see dishID): through the phone's share sheet, or
// where there is none, by copying it, which the button confirms for a moment. In a message,
// the link shows the dish: its name, canteen, day, price and photo, in the sharer's language
// (&lang=de; see dishPreview in page.go). Opening it scrolls to the canteen and opens the dish
// (see showSharedDish).

const COPIED_FOR = 2000; // ms the button says the link was copied

// dishID names a dish in a link, as dishID in page.go does: 8 hex digits of the FNV-1a hash of
// its canteen and its names.
function dishID(canteen, dish) {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(`${canteen}\n${dish.dataset.nameDe}\n${dish.dataset.name}`)) {
    h = Math.imul(h ^ b, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// shareButton is the Share button of an opened dish, put after its star (see addDetail): its
// text, then the share icon.
function shareButton() {
  const button = Object.assign(document.createElement('button'), { className: 'link', type: 'button' });
  button.dataset.share = '';
  const label = document.createElement('span');
  setText(label, 'share');
  // Browsers don't underline an image, so the icon lies over spaces, which are underlined
  // with the text (see app.css).
  const icon = Object.assign(document.createElement('span'), { className: 'share-icon', textContent: '\u2002\u2002\u2002' });
  icon.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-share');
  svg.append(use);
  icon.append(svg);
  button.append(label, icon);
  return button;
}

async function shareDish(button) {
  countUse('shares');
  const dish = button.closest('.dish');
  const card = dish.closest('.canteen');
  const meal = dish.closest('.dishes').dataset.meal;
  const lang = language();
  const url = new URL('/', location.href);
  url.searchParams.set('day', body.dataset.date);
  url.searchParams.set('meal', meal);
  url.searchParams.set('dish', dishID(card.dataset.id, dish));
  if (lang === 'de') url.searchParams.set('lang', 'de');
  url.hash = card.dataset.id;
  const name = shownText(dish.querySelector('.name-text'), lang);
  const when = `${shownText(document.getElementById('when-day'), lang)}, ${textIn(lang, meal)}`;
  const text = `${name} – ${card.dataset.name} (${when})`;
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: name, text, url: url.href });
    } catch { /* closed without sharing */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(`${text}\n${url.href}`);
  } catch {
    return; // no way to share here
  }
  const label = button.firstElementChild;
  setText(label, 'linkCopied');
  clearTimeout(button.copied);
  button.copied = setTimeout(() => setText(label, 'share'), COPIED_FOR);
}

// showSharedDish scrolls to the canteen a shared link names (#<canteen>), once the menus show,
// and opens the dish (&dish=<id>). The canteen and the dish are then
// taken out of the address, so that loading the page again doesn't jump there again. A dish that only
// a search hides ends the search. One the visitor's settings hide (another campus, say) stays hidden, and
// a note at the top says so, with a button to show it anyway. A dish that isn't on the menu any
// more leaves the canteen closed. When the link's day has passed, the server sends it on to today
// with that day in &was, and a note says so.
function showSharedDish() {
  let id = '';
  try { id = decodeURIComponent(location.hash.slice(1)); } catch { /* a broken link: no canteen */ }
  if (id.startsWith('sync=')) return; // a sync chain's link (see sync.js)
  const url = new URL(location.href);
  const dishParam = url.searchParams.get('dish');
  const was = url.searchParams.get('was');
  if (!id && !dishParam) return;
  if (dishParam) countUse('sharedOpens');
  url.hash = '';
  url.searchParams.delete('dish');
  url.searchParams.delete('lang');
  url.searchParams.delete('was');
  history.replaceState(history.state, '', url.pathname + url.search);
  removeSharedNotes();
  const card = cards.find((c) => c.dataset.id === id);
  const dish = card && dishParam && [...card.querySelectorAll(`.dishes[data-meal="${state.meal}"] > .dish`)]
    .find((d) => dishID(id, d) === dishParam);
  if (dish?.hidden && state.query !== '') {
    clearSearch();
    apply();
  }
  if (dish?.hidden) showHiddenNote(dish);
  if (was) showPassedNote(was); // above the other
  if (card && !dish?.hidden) openShared(card, dish);
}

function openShared(card, dish) {
  if (card.hidden || !card.offsetParent) return;
  window.scrollTo(0, Math.max(0, window.scrollY + card.getBoundingClientRect().top - 12));
  const details = dish?.querySelector('details');
  if (details && !details.open) toggleDish(details); // scrolls the dish to the middle
}

// The notes go above the menus, like the server's (see .notice), and leave with the day shown.
function removeSharedNotes() {
  for (const note of document.querySelectorAll('.shared-note')) note.remove();
}
function addSharedNote(...content) {
  const note = Object.assign(document.createElement('p'), { className: 'notice shared-note' });
  note.append(...content);
  offlineNotice.after(note);
  toTop();
  return note;
}
function showHiddenNote(dish) {
  const text = document.createElement('span');
  setText(text, 'sharedHidden');
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'link' });
  setText(button, 'showAnyway');
  const note = addSharedNote(text, ' ', button);
  button.addEventListener('click', () => {
    note.remove();
    if (!dish.isConnected) return; // the menus changed meanwhile
    dish.toggleAttribute('data-anyway', true); // until another day shows
    apply();
    openShared(dish.closest('.canteen'), dish);
  });
}
function showPassedNote(was) {
  const day = body.dataset.date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(was) || Number.isNaN(Date.parse(was)) || was >= day) return;
  const long = (lang, date) => (mode() ? date : weekDate(lang, date, { weekday: 'long', day: 'numeric', month: 'long' }));
  addSharedNote(...spansInLanguages((lang) => textIn(lang, 'sharedPassed').replace('%s', long(lang, was)).replace('%s', long(lang, day))));
}
