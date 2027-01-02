// ---------- open / closed labels, today only, kept current while the page is open ----------
//
// Open: "Open · 42 min", amber in the last CLOSING_SOON minutes. Closed: when it opens next
// today ("Opens 11:15", within the hour "Opens in 25 min"; before dinner "Dinner 17:30" or
// "Dinner in 25 min"), and once the day's last window has ended, when it opens on a later day
// with menus, by its short weekday, tomorrow too ("Opens Mon 11:15"; data-next from the
// server), or just "Closed". The red dot says it's closed till then.

const CLOSING_SOON = 15; // minutes

function refreshStatus() {
  if (!isToday) return;
  if (leavePastDay()) return;
  for (const card of cards) {
    const label = card.querySelector('[data-status]');
    if (!label) continue;
    label.hidden = false;
    const closes = closingTime(card.dataset.hours);
    if (closes) {
      const left = minutesLeft(closes);
      label.className = `status open${left <= CLOSING_SOON ? ' soon' : ''}`;
      setText(label, 'open');
      label.dataset.minutes = left; // as shown, see the way into the Informatiker mode
      label.append(` · ${mode() ? 'TTL ' : ''}${timeLeft(left)}`);
      continue;
    }
    delete label.dataset.minutes;
    label.className = 'status closed';
    const opens = openingTime(card.dataset.hours);
    if (opens) {
      const wait = minutesLeft(opens);
      const dinner = opens === dinnerFrom(card);
      if (wait <= 60) setText(label, dinner ? 'dinnerIn' : 'opensIn', timeLeft(wait));
      else setText(label, dinner ? 'dinnerAt' : 'opensAt', opens);
    } else if (card.dataset.next) {
      const [day, time] = card.dataset.next.split(' ');
      setText(label, 'opensAt', (lang) => `${laterDay(lang, day)} ${time}`);
    } else {
      setText(label, 'closed');
    }
  }
  if (settings.open === true) apply();
}

// When the canteen's dinner begins today ("17:30"), as its hours under its name say; "" without.
const dinnerFrom = (card) => card.querySelector('.canteen-meta [data-for-meal="dinner"]')?.textContent.match(/(\d{1,2}:\d{2})–/)?.[1] ?? '';

// A later day, short: its weekday within the coming week ("Mon", "Mo."), else with its date
// ("Mon 5 Jan", "Mo., 5. Jan.").
function laterDay(lang, day) {
  const soon = Date.parse(day) - Date.parse(zurichDate()) < 7 * 86400000;
  return new Intl.DateTimeFormat(lang === 'de' ? 'de-CH' : 'en-GB', { timeZone: 'UTC', weekday: 'short', ...(!soon && { day: 'numeric', month: 'short' }) })
    .format(new Date(day));
}

// A page can stay open past midnight: phones resume tabs without reloading them, and bring pages
// back from the back/forward cache. Once its day has passed, go to the current menus. Offline,
// yesterday's menus beat an error page: wait for the connection. A day that had passed already when
// it was put in the page stays: then this device's clock is ahead, and the server would send it again.
function leavePastDay() {
  if (body.dataset.date >= zurichDate() || body.dataset.date < shownOn || offlineNow()) return false;
  leavePage(() => location.replace('/'));
  return true;
}

// leavePage loads the page anew, by go(). That takes a moment, in which the old page would still
// show and could be used, only to vanish under the visitor's finger: so the placeholders show at
// once, and nothing can be tapped. Should the new page not come, the old one is back after
// LEAVE_WAIT.
const LEAVE_WAIT = 10 * 1000;
let leaving = false;
function leavePage(go) {
  if (leaving) return; // on its way
  leaving = true;
  for (const sheet of document.querySelectorAll('dialog[open]:not(#tip-window)')) sheet.close();
  root.classList.add('loading', 'waiting');
  body.inert = true;
  window.scrollTo(0, 0);
  setTimeout(() => {
    leaving = false;
    root.classList.remove('loading', 'waiting');
    body.inert = false;
    placeCards();
  }, LEAVE_WAIT);
  go();
}

// What depends on the time is brought up to date as the clock's minute changes, not a minute after
// the page opened: else a canteen would show as open for up to a minute after it closed. Browsers
// stop or slow the timers of a page out of sight, so also at once when it is back.
function showTime() {
  if (leavePastDay()) return;
  // A page showing a later day, left open overnight, may show today now.
  const becomesToday = !isToday && body.dataset.date === zurichDate();
  if (becomesToday) isToday = true;
  refreshStatus();
  if (becomesToday) apply(); // the canteens open now come first
  followMeal();
  markCalendar();
  showOtherDay();
}
function everyMinute() {
  setTimeout(() => {
    showTime();
    everyMinute();
  }, 60000 - Date.now() % 60000 + 50); // a little after, as timers may be early
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') showTime();
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) showTime();
});
window.addEventListener('online', leavePastDay);
