// ---------- searching the coming days ----------
//
// A search shows the day's matching dishes first, in the canteens as always. Below them, under
// their own heading, come the matches of the coming days, from today on: each day's dishes, one
// line each, with the canteen and the meal (the meal shown on the page is left out of its day,
// as the canteens above show it), and today's meals that are over. The same filters apply as on the page: campuses, diet,
// allergens and budget. Tapping one goes to its day with it open. At most UPCOMING_MAX show.
//
// What the days serve comes from the pages sw.js saved (see menusIn there), so it costs no
// request and works offline. A day it hasn't saved (further ahead, or before the worker
// started) is fetched like the days of a canteen's week (see weekPage), and read the same way
// (menusOfPage).

const upcomingBox = document.getElementById('upcoming');
const UPCOMING_MAX = 30;
const UPCOMING_BEST = 3; // of a meal, for a search that wishes for a value: a third of all dishes fit
const UPCOMING_WAIT = 150; // ms after the last change of the search
const fetchedMenus = new Map(); // day -> Promise<canteens, or null>, for the days sw.js hasn't saved
let upcomingKey = ''; // what the list shows, see showUpcoming
let upcomingNone = null; // the last search that found nothing on the coming days
let upcomingTimer = 0;
let workerAsked = null; // this search's question to sw.js for the saved days' menus

// menusOfPage reads a day's page as menusIn in sw.js does.
function menusOfPage(doc) {
  return [...doc.querySelectorAll('.canteen')].map((card) => {
    const until = Object.fromEntries([...card.querySelectorAll('.canteen-meta [data-for-meal]')]
      .map((span) => [span.dataset.forMeal, span.textContent.match(/–(\d{1,2}:\d{2})/)?.[1]?.padStart(5, '0')]).filter(([, to]) => to));
    const canteen = { id: card.dataset.id, campus: card.dataset.campus, name: card.dataset.name, hours: card.dataset.hours, until, lunch: [], dinner: [] };
    for (const list of card.querySelectorAll('.dishes')) {
      canteen[list.dataset.meal] = [...list.querySelectorAll(':scope > .dish')].map((dish) => ({
        ...dish.dataset, // diet, allergens, the prices, byWeight, name, nameDe
        nameDe: dish.dataset.nameDe || '',
        text: `${dish.dataset.name} ${dish.dataset.nameDe || ''} ${bothLanguages(dish.querySelector('.dish-desc'))}`,
      }));
    }
    return canteen;
  });
}

// askSavedMenus asks sw.js for the menus of the days it saved since it was last asked, once a
// search (or a look at the starred dishes): forgetMenus starts over.
function askSavedMenus() {
  workerAsked ||= askWorker({ menus: Object.fromEntries(Object.entries(dayMenus).map(([day, { saved }]) => [day, saved])) })
    .then((newer) => Object.assign(dayMenus, newer))
    .catch(() => {});
  return workerAsked;
}
function forgetMenus() {
  workerAsked = null;
  fetchedMenus.clear();
}

// Whether a canteen's meal of a day is over: today, once its hours have ended. Menus from an
// older sw.js don't know when, and count until the day is over.
const mealOver = (day, canteen, meal) => day === zurichDate() && Boolean(canteen.until?.[meal]) && zurichClock() >= canteen.until[meal];

// menusOn is what a day serves: canteens as menusIn has them, or null when the day can't be had.
function menusOn(day) {
  if (day === body.dataset.date) return Promise.resolve(menusOfPage(document));
  const saved = dayMenus[day]?.canteens;
  if (saved && saved.every((canteen) => canteen.id)) return Promise.resolve(saved); // not from an older sw.js
  if (!fetchedMenus.has(day)) {
    const menus = weekPage(day).then((doc) => (doc ? menusOfPage(doc) : null));
    fetchedMenus.set(day, menus);
    menus.then((m) => { if (m === null) fetchedMenus.delete(day); }); // tried again next time
  }
  return fetchedMenus.get(day);
}

// The matches of the coming days, in order: by day, lunch before dinner, in a meal what fits best,
// then favourite canteens first; for a wish ("light") only the best. query is the search (see
// readSearch).
async function upcomingMatches(query) {
  const days = weekDaysAhead();
  const menus = await Promise.all(days.map(menusOn));
  const fav = (canteen) => settings.fav.includes(canteen.id);
  const found = [];
  days.forEach((day, i) => {
    const canteens = (menus[i] || []).filter((canteen) => canteen.id && campusMatches(canteen.campus));
    canteens.sort((a, b) => fav(b) - fav(a));
    for (const meal of ['lunch', 'dinner']) {
      if (day === body.dataset.date && meal === state.meal) continue; // above
      const dishes = canteens.filter((canteen) => !mealOver(day, canteen, meal)).flatMap((canteen) => (canteen[meal] || [])
        .filter((dish) => dish.name && fitsSettings(dish)).map((dish) => ({ day, meal, canteen, dish, data: dish, text: textOfDish(canteen, dish), hours: canteen.hours })));
      const places = findDishes(dishes, query);
      const matches = dishes.filter((dish) => places.has(dish)).sort((a, b) => byPlace(places.get(a), places.get(b)));
      found.push(...(query.wishes.length ? matches.slice(0, UPCOMING_BEST) : matches));
    }
  });
  return found;
}

// Called by apply, whenever what shows may have changed: the search, a setting, the day.
function showUpcoming() {
  if (readSearch().blank) {
    if (upcomingKey === '') return;
    clearTimeout(upcomingTimer);
    upcomingKey = '';
    upcomingBox.hidden = true;
    upcomingBox.querySelector('.upcoming-days').replaceChildren();
    forgetMenus();
    return;
  }
  const key = JSON.stringify([state.query, body.dataset.date, state.meal, settings.diet, settings.hide, settings.campuses,
    settings.budget, settings.overBelow, settings.price, settings.star, settings.fav, state.all, settings.hideNutrition]);
  if (key === upcomingKey) return;
  upcomingKey = key;
  clearTimeout(upcomingTimer);
  upcomingTimer = setTimeout(async () => {
    await askSavedMenus();
    const found = await upcomingMatches(readSearch()); // as the days just read have its words
    if (key === upcomingKey) fillUpcoming(found);
  }, UPCOMING_WAIT);
}

// A diet's icon, as the page's (see dietIcon in page.go), named for screen readers in the
// visitor's language (see showLanguage).
const DIETS = ['vegan', 'vegetarian', 'meat', 'fish'];
function dietIconFor(diet) {
  if (!DIETS.includes(diet)) return null;
  const icon = Object.assign(document.createElement('span'), { className: 'diet-icon' });
  icon.setAttribute('role', 'img');
  icon.dataset.i18n = `aria-label:diet-${diet}`;
  icon.setAttribute('aria-label', textIn(language(), `diet-${diet}`));
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#diet-${diet}`);
  svg.append(use);
  icon.append(svg);
  return icon;
}

// noAllergens marks a dish whose canteen declares no allergens, as the page does (see .no-allergens
// in app.css): it shows only while some are filtered out.
function noAllergens(before = '') {
  const el = Object.assign(document.createElement('span'), { className: 'no-allergens' });
  setText(el, 'noAllergenInfo');
  el.prepend(before);
  return el;
}

// A dish's name in both languages, as the page writes it.
function nameSpans(name, nameDe) {
  const el = Object.assign(document.createElement('span'), { className: 'name-text' });
  if (!nameDe || nameDe === name) el.textContent = name;
  else el.append(...['en', 'de'].map((lang) => Object.assign(document.createElement('span'), { lang, textContent: lang === 'de' ? nameDe : name })));
  return el;
}

function fillUpcoming(found) {
  const list = upcomingBox.querySelector('.upcoming-days');
  const byDay = new Map();
  for (const match of found.slice(0, UPCOMING_MAX)) byDay.set(match.day, [...(byDay.get(match.day) || []), match]);
  list.replaceChildren(...[...byDay].map(([day, matches]) => {
    const section = Object.assign(document.createElement('section'), { className: 'upcoming-day' });
    const title = Object.assign(document.createElement('h3'), { className: 'upcoming-date' });
    if (day === zurichDate()) setText(title, 'today');
    else title.append(...spansInLanguages((lang) => weekDate(lang, day, { weekday: 'long', day: 'numeric', month: 'long' })));
    const ul = Object.assign(document.createElement('ul'), { className: 'upcoming-dishes' });
    ul.append(...matches.map(({ meal, canteen, dish }) => {
      const li = document.createElement('li');
      const button = Object.assign(document.createElement('button'), { type: 'button', className: 'upcoming-dish' });
      Object.assign(button.dataset, { day, meal, diet: dish.diet || '', canteen: canteen.id, dish: dishID(canteen.id, { dataset: dish }) });
      if ([dish.name, dish.nameDe].filter(Boolean).map(starKey).some((k) => settings.star.some((n) => starKey(n) === k))) button.classList.add('starred');
      const name = Object.assign(document.createElement('span'), { className: 'week-name' });
      name.append(...[dietIconFor(dish.diet)].filter(Boolean), nameSpans(dish.name, dish.nameDe));
      const price = Object.assign(document.createElement('span'), { className: 'price', textContent: dish[priceGroup()] || '' });
      if (dish.byWeight && price.textContent) price.append(Object.assign(document.createElement('small'), { textContent: '/100g' }));
      const where = Object.assign(document.createElement('span'), { className: 'upcoming-where' });
      const mealName = document.createElement('span');
      setText(mealName, meal);
      where.append(`${canteen.name} · `, mealName);
      if (!dish.allergens) where.append(noAllergens(' · '));
      price.append(...goalTexts(dish));
      button.append(name, price, where);
      li.append(button);
      return li;
    }));
    section.append(title, ul);
    return section;
  }));
  const more = upcomingBox.querySelector('.upcoming-more');
  more.hidden = found.length <= UPCOMING_MAX;
  if (!more.hidden) setText(more, 'upcomingMore', found.length - UPCOMING_MAX);
  upcomingBox.hidden = found.length === 0;
  upcomingNone = found.length === 0 ? state.query : null;
  if (upcomingNone !== null && isElsewhere(readSearch())) {
    emptyBox.hidden = false;
    showEmpty(readSearch());
  }
}

upcomingBox.addEventListener('click', (e) => {
  const button = e.target.closest('.upcoming-dish');
  if (!button) return;
  countUse('upcomingOpens');
  goToDish(button.dataset.day, button.dataset.meal, button.dataset.canteen, button.dataset.dish);
});

// ---------- when starred dishes are next on the menu ----------
//
// The list of starred dishes in the settings says, under each, the first day of the coming days
// it is served, and where (favourite canteens first), or that the coming days don't have it. Today
// counts only while the meal is still served. The
// days are those the search looks in; the visitor's filters don't matter here.

async function showStarredNext() {
  const rows = [...dialog.querySelectorAll('[data-setting="star"] button')];
  if (rows.length === 0) return;
  forgetMenus(); // menus as they are now
  await askSavedMenus();
  const days = weekDaysAhead();
  const menus = await Promise.all(days.map(menusOn));
  const fav = (canteen) => settings.fav.includes(canteen.id);
  for (const row of rows) {
    if (!row.isConnected) continue;
    const key = starKey(row.value);
    let next = null;
    days.some((day, i) => {
      const canteens = [...(menus[i] || [])].sort((a, b) => fav(b) - fav(a));
      for (const meal of ['lunch', 'dinner']) {
        const canteen = canteens.find((c) => !mealOver(day, c, meal)
          && (c[meal] || []).some((dish) => [dish.name, dish.nameDe].filter(Boolean).map(starKey).includes(key)));
        if (canteen) {
          next = { day, canteen };
          return true;
        }
      }
      return false;
    });
    const line = row.querySelector('.star-next') || Object.assign(document.createElement('span'), { className: 'star-next' });
    if (next) {
      const day = (lang) => (next.day === zurichDate() ? textIn(lang, 'today')
        : weekDate(lang, next.day, { weekday: 'short', day: 'numeric', month: 'short' }));
      line.replaceChildren(...spansInLanguages((lang) => `${textIn(lang, 'starNext')} ${day(lang)} · ${next.canteen.name}`));
    } else if (menus.some(Boolean)) {
      setText(line, 'starNotNext');
    } else {
      continue; // nothing known
    }
    row.querySelector('span').after(line);
  }
}
