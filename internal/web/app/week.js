// ---------- a canteen's week ----------
//
// A canteen's name, also of one listed as not serving (see showNotServing), opens a sheet with
// what it serves each day of the week, one line per dish: its diet, name and price, the starred ones marked. Dishes the
// filters hide (diet, allergens, budget) are left out and counted. Arrows go to the weeks
// before and after, as far as there are menus from today on; tapping a dish goes to its day
// with it open. This week's days that have passed show too, greyed, and can't be tapped.
//
// A day the canteen doesn't serve the meal on says so only if it usually does on that weekday
// (its page then lists the canteen under "No lunch", see idleView in page.go). Else, as on the
// Saturdays of a canteen that never opens on one, the day is left out.
//
// The days come from their pages, as switching to them would fetch them: offline, from the
// copies the worker saved (see sw.js), so the week works offline too, the days that have passed
// (past=1) included. They are kept for a while (DAYS_KEPT), so going back and forth doesn't fetch them again.

const weekSheet = document.getElementById('week');
const weekList = weekSheet.querySelector('.week-days');
const DAYS_KEPT = 10 * 60 * 1000;
const weekPages = new Map(); // day -> { at, page: Promise<Document, null if it didn't come, false if no menus> }
let weekCanteen = '';
let weekMonday = '';
let weekMeal = 'lunch';

const shiftDate = (date, days) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const mondayOf = (date) => shiftDate(date, -((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7));

// The days with menus from today on, and the Mondays of their weeks.
const weekDaysAhead = () => [...new Set(dayLinks.map(dayOf))].filter((day) => day >= zurichDate()).sort();
const weekMondays = () => [...new Set(weekDaysAhead().map(mondayOf))];

// This week's days before today, which may have had menus.
function weekDaysPassed() {
  const days = [];
  for (let day = mondayOf(zurichDate()); day < zurichDate(); day = shiftDate(day, 1)) days.push(day);
  return days;
}

// Only worth it with another day to see: else the names are no buttons.
const hasWeek = () => weekDaysAhead().length > 1 || weekDaysPassed().length > 0;
function showWeekLinks() {
  const more = hasWeek();
  for (const el of document.querySelectorAll('.canteen-name')) el.disabled = !more;
}

function weekPage(day) {
  if (day === body.dataset.date) return Promise.resolve(document);
  const kept = weekPages.get(day);
  if (kept && Date.now() - kept.at < DAYS_KEPT) return kept.page;
  const passed = day < zurichDate();
  const page = (passed
    ? fetch(`/?day=${day}&past=1`)
    : fetch(`/?day=${day}`, { headers: { 'X-Mensaplan-Page': '1', ...(offlineNow() && { 'X-Mensaplan-Offline': '1' }) } }))
    .then(async (response) => {
      if (passed && response.status === 404) return false;
      // Offline, the worker answers a day it hasn't saved with another one.
      if (!response.ok || new URL(response.url).searchParams.get('day') !== day) return null;
      return new DOMParser().parseFromString(await response.text(), 'text/html');
    })
    .catch(() => null);
  weekPages.set(day, { at: Date.now(), page });
  page.then((doc) => { if (doc === null) weekPages.delete(day); }); // tried again next time
  return page;
}

// openWeek opens the week of a canteen: its card, or its line in the list of those not serving.
function openWeek(card) {
  countUse('weeks');
  weekCanteen = card.dataset.id;
  weekMeal = state.meal;
  const mondays = weekMondays();
  const shown = mondayOf(body.dataset.date);
  weekMonday = mondays.includes(shown) ? shown : mondays[0] ?? mondayOf(zurichDate());
  weekMoved = false;
  weekSheet.querySelector('#week-title').textContent = card.dataset.name;
  // Saved pages from before the address was in them have none.
  weekSheet.querySelector('.week-place').hidden = !card.dataset.address;
  Object.assign(weekSheet.querySelector('#week-address'), { href: card.dataset.map || '', textContent: card.dataset.address || '' });
  openSheet(weekSheet);
  showWeek();
}

// The week opens at today, with the days that have passed above it: scrolled there again as the days
// come in, until the visitor scrolls themselves. Not where the top of the window doesn't stay in
// place, on a phone held sideways (see .week-top in app.css): its title would be out.
let weekMoved = false;
for (const type of ['touchmove', 'wheel', 'keydown', 'pointerdown']) {
  weekSheet.addEventListener(type, () => { weekMoved = true; }, { passive: true });
}
// Another week or meal: from its first day, or from today again.
function showWeekAgain() {
  weekMoved = false;
  weekSheet.scrollTop = 0;
  showWeek();
}
function weekToToday() {
  const top = weekSheet.querySelector('.week-top');
  const day = weekList.querySelector('.week-day:not(.past)');
  if (weekMoved || !day?.previousElementSibling || getComputedStyle(top).position !== 'sticky') return;
  weekSheet.scrollTop = day.offsetTop - top.offsetHeight;
}

// Dates in the page's language, for "Mon 4 – Fri 8 January".
const weekDate = (lang, date, options) => new Intl.DateTimeFormat(lang === 'de' ? 'de-CH' : 'en-GB', { timeZone: 'UTC', ...options })
  .format(new Date(`${date}T12:00:00Z`));
const spansInLanguages = (text) => ['en', 'de'].map((lang) => Object.assign(document.createElement('span'), { lang, textContent: text(lang) }));

function showWeek() {
  const mondays = weekMondays();
  const at = mondays.indexOf(weekMonday);
  weekSheet.querySelector('[data-week-step="-1"]').disabled = at <= 0;
  weekSheet.querySelector('[data-week-step="1"]').disabled = at < 0 || at >= mondays.length - 1;
  for (const button of weekSheet.querySelectorAll('[data-week-meal]')) {
    button.setAttribute('aria-pressed', String(button.dataset.weekMeal === weekMeal));
  }
  const passed = weekMonday === mondayOf(zurichDate()) ? weekDaysPassed() : [];
  const days = [...passed, ...weekDaysAhead().filter((day) => mondayOf(day) === weekMonday)];
  showWeekRange(days);
  const monday = weekMonday;
  const meal = weekMeal;
  const rows = days.map((day) => {
    const row = Object.assign(document.createElement('section'), { className: 'week-day' });
    row.dataset.day = day;
    const date = Object.assign(document.createElement('h3'), { className: 'week-date' });
    const [, month, dayOfMonth] = day.split('-').map(Number);
    date.append(...spansInLanguages((lang) => weekDate(lang, day, { weekday: 'short' })), document.createElement('br'),
      `${dayOfMonth}.${month}.`);
    date.classList.toggle('current', day === body.dataset.date);
    row.classList.toggle('past', day < zurichDate());
    const list = Object.assign(document.createElement('ul'), { className: 'week-dishes loading' });
    list.append(Object.assign(document.createElement('li'), { className: 'sk' }));
    row.append(date, list);
    return row;
  });
  weekList.replaceChildren(...rows);
  weekToToday();
  Promise.all(rows.map(async (row) => {
    const doc = await weekPage(row.dataset.day);
    if (!row.isConnected) return; // another week or meal by now
    // Without menus at all (a day that has passed), or not a day the canteen serves the meal on.
    if (doc === false || (doc && !weekDishes(doc).length && !usuallyServes(doc))) row.remove();
    else fillWeekDay(row.querySelector('.week-dishes'), doc, row.dataset.day);
    weekToToday();
  })).then(() => {
    const left = rows.filter((row) => row.isConnected);
    if (left.length) showWeekRange(left.map((row) => row.dataset.day));
    // No day left, like the dinners of a canteen that only has lunch: said once.
    else if (!weekList.firstChild && monday === weekMonday && meal === weekMeal) {
      const note = Object.assign(document.createElement('p'), { className: 'week-note week-none' });
      setText(note, meal === 'dinner' ? 'noDinner' : 'noLunch');
      weekList.append(note);
    }
  });
}

// "Mon 4 – Fri 8 January", from the first of days to the last. The first day's month only when
// the week spans two: "Mon 28 December – Fri 1 January".
function showWeekRange(days) {
  const twoMonths = days.length > 0 && days[0].slice(5, 7) !== days.at(-1).slice(5, 7);
  const text = (lang) => {
    const last = weekDate(lang, days.at(-1), { weekday: 'short', day: 'numeric', month: 'long' });
    if (days.length === 1) return last;
    return `${weekDate(lang, days[0], { weekday: 'short', day: 'numeric', ...(twoMonths && { month: 'long' }) })} – ${last}`;
  };
  weekSheet.querySelector('.week-range').replaceChildren(...(days.length ? spansInLanguages(text) : []));
}

// What the canteen serves at the meal, on a day's page.
const weekDishes = (doc) => [...doc.querySelectorAll(`.canteen[data-id="${CSS.escape(weekCanteen)}"] .dishes[data-meal="${weekMeal}"] > .dish`)];
// Whether a day's page says it usually serves the meal on that weekday, though not that day.
const usuallyServes = (doc) => !!doc.querySelector(`#not-serving li[data-id="${CSS.escape(weekCanteen)}"][data-missing~="${weekMeal}"]`);

function fillWeekDay(list, doc, day) {
  list.classList.remove('loading');
  const note = (key, count) => {
    const li = Object.assign(document.createElement('li'), { className: 'week-note' });
    setText(li, key, count);
    return li;
  };
  if (!doc) {
    list.replaceChildren(note('weekNotSaved'));
    return;
  }
  const dishes = weekDishes(doc);
  if (dishes.length === 0) {
    list.replaceChildren(note(weekMeal === 'dinner' ? 'noDinner' : 'noLunch'));
    return;
  }
  const shown = dishes.filter((dish) => fitsSettings(dish.dataset));
  // The meal's hours that day, from its card (" · 11:00–14:00").
  const hours = doc.querySelector(`.canteen[data-id="${CSS.escape(weekCanteen)}"] .canteen-meta [data-for-meal="${weekMeal}"]`)?.textContent.replace(/^[\s·]+/, '');
  list.replaceChildren(...shown.map((dish) => {
    const li = document.createElement('li');
    // A day that has passed can't be opened: its dishes are only shown.
    const button = day < zurichDate()
      ? Object.assign(document.createElement('div'), { className: 'week-dish' })
      : Object.assign(document.createElement('button'), { type: 'button', className: 'week-dish' });
    button.dataset.dish = dishID(weekCanteen, dish);
    button.dataset.day = day;
    button.dataset.diet = dish.dataset.diet;
    if (isStarred(dish)) button.classList.add('starred');
    const name = Object.assign(document.createElement('span'), { className: 'week-name' });
    name.append(...[...dish.querySelectorAll('.dish-name > .diet-icon')].map((icon) => icon.cloneNode(true)),
      dish.querySelector('.name-text').cloneNode(true));
    const price = dish.querySelector('.price').cloneNode(true);
    price.querySelector('.price-value').textContent = dish.dataset[priceGroup()];
    price.querySelectorAll('.goal-value, .protein-value').forEach((el) => el.remove()); // the day shown has them (see showPrices)
    price.querySelector('.dish-new')?.remove(); // the day shown marks it
    button.append(name, price);
    li.append(button);
    if (!dish.dataset.allergens) li.append(noAllergens());
    return li;
  }));
  // Counted: what the diet or the budget hides. Not what the allergens do, which no one should
  // be reminded of.
  const hidden = dishes.filter((dish) => !allergenHidden(dish.dataset) && !fitsSettings(dish.dataset)).length;
  if (hidden > 0) list.append(note('weekHidden', hidden));
  if (hours) list.prepend(Object.assign(document.createElement('li'), { className: 'week-hours', textContent: hours }));
}

// goToDish shows a dish of a canteen (its id, see dishID) on a day and meal, open, as a shared
// link opens it (see showSharedDish): a dish tapped in the week, or in the search of the coming
// days (see upcoming.js).
async function goToDish(day, meal, canteen, dish) {
  const url = `/?day=${day}&meal=${meal}&dish=${dish}`;
  // Not if the visitor went elsewhere meanwhile, or the day didn't come: the address then stays
  // that of the day shown.
  if ((switching || day !== body.dataset.date || meal !== state.meal) && !await switchDay(url, true)) return;
  history.replaceState(history.state, '', `${url}#${canteen}`);
  showSharedDish();
}

// One listener for the cards and the list of those not serving, as switching days replaces both.
document.querySelector('main').addEventListener('click', (e) => {
  const opener = e.target.closest('[data-week]');
  if (!opener || !hasWeek()) return;
  openWeek(opener.closest('.canteen, #not-serving li'));
});
weekSheet.addEventListener('click', (e) => {
  const step = e.target.closest('[data-week-step]');
  if (step) {
    const mondays = weekMondays();
    weekMonday = mondays[mondays.indexOf(weekMonday) + Number(step.dataset.weekStep)] ?? weekMonday;
    showWeekAgain();
    return;
  }
  const meal = e.target.closest('[data-week-meal]');
  if (meal) {
    weekMeal = meal.dataset.weekMeal;
    showWeekAgain();
    return;
  }
  const dish = e.target.closest('button.week-dish');
  if (dish) {
    closeSheet(weekSheet);
    goToDish(dish.dataset.day, weekMeal, weekCanteen, dish.dataset.dish);
  }
});
closesSheet(weekSheet, document.getElementById('close-week'));
swipeCloses(weekSheet);
