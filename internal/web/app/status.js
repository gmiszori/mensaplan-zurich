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

// A page showing today can stay open past midnight: phones resume tabs without reloading
// them, and bring pages back from the back/forward cache. Once its day has passed, go to the
// current menus. Offline, yesterday's menus beat an error page: wait for the connection.
function leavePastDay() {
  if (!isToday || body.dataset.date === zurichDate() || offlineNow()) return false;
  location.replace('/');
  return true;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') leavePastDay();
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) leavePastDay();
});
window.addEventListener('online', leavePastDay);
