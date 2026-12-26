// ---------- filtering ----------

const state = {
  meal: 'lunch', // "lunch" or "dinner"; start.js sets the first (firstMeal), once the filters can be read
  query: '',
  all: false, // every dish shows for now, whatever the filters (see showAll)
  mealPicked: false, // by the visitor, on the day shown (see followMeal)
};

// The meal in the link (the picker keeps it when switching days), otherwise as usualMeal
// decides for the page's menus. The server decides about the same way, without the visitor's
// filters; this also serves saved pages, which keep the meal of when they were saved.
function firstMeal() {
  const asked = new URLSearchParams(location.search).get('meal');
  if (asked === 'lunch' || asked === 'dinner') return asked;
  return usualMeal(isToday, menusOfPage(document));
}

// usualMeal is the meal a day opens with: lunch, except today once the lunches the visitor
// would see are over, when dinner is what people are looking for, if there is one. Those
// lunches are of the canteens on their campuses with a lunch dish that fits their settings
// (all the canteens' if none has one); over once the last of them ends (at 15:00 if none says
// when). canteens are as menusOfPage reads them.
const LUNCH_OVER = '15:00'; // for lunches without hours
function usualMeal(today, canteens) {
  if (!today || !canteens.some((canteen) => canteen.dinner.length > 0)) return 'lunch';
  const lunches = canteens.filter((canteen) => canteen.lunch.length > 0);
  const seen = lunches.filter((canteen) => campusMatches(canteen.campus) && canteen.lunch.some(fitsSettings));
  const ends = (seen.length ? seen : lunches).map((canteen) => canteen.until?.lunch || LUNCH_OVER).sort();
  return ends.length === 0 || zurichClock() >= ends.at(-1) ? 'dinner' : 'lunch';
}

// followMeal has a page left open go on to dinner, in place, once the lunches are over, as opening
// it then would. Not when the visitor picked the meal (or a link did), nor while they use the page:
// it waits until they left it alone for MEAL_IDLE, or come back to it.
const MEAL_IDLE = 60 * 1000;
function followMeal() {
  if (state.meal !== 'lunch' || state.mealPicked || !isToday || switching || updating || leaving || animating) return;
  if (state.query.trim() !== '' || document.querySelector('dialog[open]') || pickerOpen()) return;
  if (Date.now() - usedClock < MEAL_IDLE || new URLSearchParams(location.search).has('meal')) return;
  if (firstMeal() !== 'dinner') return;
  state.meal = 'dinner';
  showMealLabel();
  apply();
  toTop();
  fadeInMenus();
}

// toTop goes to the top of the menus, whose first ones changed: a search or a filter would else
// leave the visitor somewhere in the new list, or at its end.
function toTop() {
  if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'instant' });
}

// No campus selected in the settings means all campuses.
const campusMatches = (campus) => state.all || settings.campuses.length === 0 || settings.campuses.includes(campus);

function dietMatches(diet) {
  if (state.all) return true;
  if (settings.diet === 'vegan') return diet === 'vegan';
  if (settings.diet === 'vegetarian') return diet === 'vegan' || diet === 'vegetarian';
  return true;
}

// These take what the page says about a dish: its dataset, or the same from a saved page (see
// menusIn in sw.js).
const allergenHidden = (dish) => dish.allergens.split(' ').some((a) => a && settings.hide.includes(a));

// The budget is a price in CHF for the chosen price group, or not set for no limit.
// Dishes without a price, or priced per 100g, are always within it.
const BUDGET_OFF = 15.5; // the slider's right end
const priceGroup = () => (['staff', 'external'].includes(settings.price) ? settings.price : 'student');
const hasBudget = () => typeof settings.budget === 'number' && settings.budget < BUDGET_OFF;
function tooDear(dish) {
  if (state.all || !hasBudget() || dish.byWeight) return false;
  return parseFloat(dish[priceGroup()]) > settings.budget;
}
const overBudget = (dish) => tooDear(dish.dataset);

// Whether a dish shows with the settings: its diet, its allergens and the budget.
// The allergens filtered out are, always: nobody should meet them by showing everything.
const fitsSettings = (dish) => !allergenHidden(dish) && dietMatches(dish.diet) && (!tooDear(dish) || settings.overBelow === true);

// Whether only the canteens open now show, on a day that is today or not.
const onlyOpen = (today) => settings.open === true && today && !state.all;

// The dishes of a list, without its "Over budget" label.
const dishesOf = (list) => list.querySelectorAll(':scope > .dish');

// Current time in Zurich as "HH:MM", whatever the visitor's time zone.
const zurichClock = () => clockFormat.format(new Date());

// The date of a time (a Date or milliseconds) in Zurich as "YYYY-MM-DD", like the server's
// dates and ISO 8601.
function isoDate(time) {
  const parts = Object.fromEntries(dateFormat.formatToParts(time).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// Today's date in Zurich as "YYYY-MM-DD".
function zurichDate() {
  return isoDate(new Date());
}

// hours looks like "11:15-14:00 17:30-19:30".
// closingTime is when the current opening window ends ("13:30"), or "" while closed.
function closingTime(hours) {
  const now = zurichClock();
  for (const window of hours.split(' ')) {
    const [from, to] = window.split('-');
    if (from && now >= from && now < to) return to;
  }
  return '';
}

// openingTime is when the next opening window today begins ("17:30"), or "" if none does.
function openingTime(hours) {
  const now = zurichClock();
  return hours.split(' ').map((window) => window.split('-')[0]).find((from) => from && now < from) || '';
}

function isOpen(hours) {
  return closingTime(hours) !== '';
}

// minutesLeft is the time until a clock time, and timeLeft writes it as "1h 20" or "45 min".
function minutesLeft(to) {
  const minutes = (clock) => { const [h, m] = clock.split(':'); return +h * 60 + +m; };
  return minutes(to) - minutes(zurichClock());
}
function timeLeft(left) {
  return left < 60 ? `${left} min` : `${Math.floor(left / 60)}h ${String(left % 60).padStart(2, '0')}`;
}

function notice(id, key, count) {
  const el = document.getElementById(id);
  el.hidden = count === 0;
  setText(el, key, count);
}

// showNotServing lists, after all the canteens, those on the visitor's campuses that serve
// nothing at the meal shown, though they usually do on that weekday (see idleView in page.go),
// favourites first. Not while searching: they have nothing to find.
function showNotServing() {
  const box = document.getElementById('not-serving');
  if (!box) return;
  const items = [...box.querySelectorAll('li')];
  const fav = (li) => settings.fav.includes(li.dataset.id);
  let shown = 0;
  for (const li of items) {
    // data-serves: a page saved by an older version, which listed every canteen without the meal.
    const missing = li.dataset.missing?.split(' ') ?? ['lunch', 'dinner'].filter((meal) => !li.dataset.serves.split(' ').includes(meal));
    li.hidden = !campusMatches(li.dataset.campus) || !missing.includes(state.meal);
    li.classList.toggle('fav', fav(li));
    if (!li.hidden) shown++;
  }
  items.sort((a, b) => fav(b) - fav(a) || a.dataset.order - b.dataset.order);
  box.querySelector('ul').append(...items);
  for (const span of box.querySelectorAll('[data-for-meal]')) span.hidden = span.dataset.forMeal !== state.meal;
  box.hidden = shown === 0 || state.query.trim() !== '';
}

// The dishes the search finds, with their place (see findDishes), of both meals; and what the menus
// were last sorted by, and the values shown for it. null without a search.
let searchPlaces = null;
let shownGoals = '';
function search(shows) {
  const query = readSearch();
  const before = searchPlaces;
  searchPlaces = query.blank ? null : new Map();
  if (searchPlaces) {
    for (const meal of ['lunch', 'dinner']) {
      const dishes = dishesOnPage(meal).filter(({ dish }) => shows(dish));
      for (const [{ dish }, place] of findDishes(dishes, query)) searchPlaces.set(dish, place);
    }
  }
  if (before || searchPlaces) sortAllDishes();
  const goals = searchGoals(query).join();
  if (goals !== shownGoals) {
    shownGoals = goals;
    for (const dish of document.querySelectorAll('.dish')) showGoalValue(dish);
    lastLayout = '';
  }
  showSearchNote(query);
  return query;
}

function apply() {
  // Dishes without allergens are marked while any is filtered out (see .no-allergens in app.css).
  root.toggleAttribute('data-hides-allergens', settings.hide.length > 0);
  const openNow = onlyOpen(isToday);
  const open = new Map(cards.map((card) => [card, campusMatches(card.dataset.campus) && (!openNow || isOpen(card.dataset.hours))]));
  const query = search((dish) => open.get(dish.closest('.canteen')) && fitsSettings(dish.dataset));
  let shown = 0;
  let starredHits = 0;

  for (const card of cards) {
    let visibleDishes = 0;

    for (const list of card.querySelectorAll('.dishes')) {
      const active = list.dataset.meal === state.meal;
      list.hidden = !active;
      let overShown = false;
      for (const dish of dishesOf(list)) {
        const fits = fitsSettings(dish.dataset);
        // Those of the other meal count too, but none that the settings hide.
        if (open.get(card) && fits && dish.hasAttribute('data-starred')) starredHits++;
        const over = overBudget(dish);
        const anyway = dish.hasAttribute('data-anyway'); // see showAnyway
        const ok = anyway || (open.get(card) && fits && (!searchPlaces || searchPlaces.has(dish)));
        dish.hidden = !ok;
        if (ok && over) overShown = true;
        if (active && ok) visibleDishes++;
      }
      list.querySelector(':scope > .over-budget').hidden = !overShown;
      // No divider above the first shown item or under the off-budget label, also when hidden
      // dishes sit before or between them.
      let previous = null;
      for (const item of list.children) {
        if (item.hidden) continue;
        item.classList.toggle('first-shown', previous === null);
        item.classList.toggle('after-label', previous?.classList.contains('over-budget') === true);
        previous = item;
      }
    }
    for (const span of card.querySelectorAll('[data-for-meal]')) {
      span.hidden = span.dataset.forMeal !== state.meal;
    }

    card.hidden = visibleDishes === 0;
    if (!card.hidden) shown++;
  }

  // What another day or meal has is looked for by showUpcoming, which says so if it finds nothing.
  emptyBox.hidden = shown > 0 || cards.length === 0 || (isElsewhere(query) && upcomingNone !== state.query);
  if (!emptyBox.hidden) showEmpty(query);
  notice('starred-hits', starredHits === 1 ? 'starredTodayOne' : 'starredToday', starredHits);

  for (const button of document.querySelectorAll('[data-meal-button]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mealButton === state.meal));
  }
  showNotServing();
  showUpcoming();
  placeCards();
}

// ---- nothing to show ----

const emptyBox = document.getElementById('no-results');
const allShown = document.getElementById('all-shown');

// showEmpty says why no dish shows: no canteen serves the meal that day, nothing is found for the
// search, or nothing fits the filters. Then it lists those, with a button to the settings, and one
// to show everything if that would bring any dish. A search that would leave something out finds
// nothing: the menus don't always say what a dish has, so it leads to the allergen filter instead.
function showEmpty(query) {
  const dishes = dishesOnPage(state.meal);
  const found = [...findDishes(dishes, query).keys()].map(({ dish }) => dish);
  const filtered = found.length > 0;
  setText(document.getElementById('no-results-text'), query.leavesOut ? 'cantLeaveOut' : filtered ? 'noFits' : dishes.length > 0 ? 'noFinds'
    : state.meal === 'dinner' ? 'noneDinner' : 'noneLunch');
  const names = emptyBox.querySelector('.empty-filters');
  names.replaceChildren(...spansInLanguages((lang) => [...searchName(lang), ...(filtered ? filterNames(lang) : [])].join(', ')));
  names.hidden = dishes.length === 0;
  emptyBox.querySelector('.empty-buttons').hidden = !filtered && !query.leavesOut;
  setText(document.getElementById('empty-settings'), query.leavesOut ? 'allergens' : 'settings');
  document.getElementById('empty-all').hidden = !found.some((dish) => !allergenHidden(dish.dataset));
}

// What is searched for, and the filters that are on, in words: "vegan", "up to 9.00", "Zentrum".
function searchName(lang) {
  const query = state.query.trim();
  return query === '' ? [] : [lang === 'de' ? `«${query}»` : `“${query}”`];
}
function filterNames(lang) {
  const chosen = (key) => [...dialog.querySelectorAll(`[data-setting="${key}"] button[value]`)]
    .filter((button) => settings[key].includes(button.value)).map((button) => shownText(button, lang));
  const names = [];
  if (!state.all) {
    if (['vegan', 'vegetarian'].includes(settings.diet)) names.push(textIn(lang, settings.diet).toLowerCase());
    if (hasBudget() && settings.overBelow !== true) names.push(textIn(lang, 'upTo').replace('%d', settings.budget.toFixed(2)));
    names.push(...chosen('campuses'));
    if (onlyOpen(isToday)) names.push(textIn(lang, 'onlyOpen'));
  }
  const without = chosen('hide').join(', ');
  if (without) names.push(textIn(lang, 'without').replace('%d', lang === 'en' ? without.toLowerCase() : without));
  return names;
}

// showAll shows every dish but those with an allergen filtered out, or, with on false, goes back to
// the filters. The settings stay as they are: it lasts until the visitor turns the filters back on,
// changes one of them, or leaves the page.
function showAll(on) {
  if (state.all === on) return;
  state.all = on;
  allShown.hidden = !on;
  if (on) setText(allShown.firstElementChild, settings.hide.length > 0 ? 'allShownBut' : 'allShown');
  sortAllDishes(); // those over the budget are last, or not
  apply();
  markUnmatchedDays();
  toTop();
  fadeInMenus();
}
document.getElementById('empty-all').addEventListener('click', () => showAll(true));
document.getElementById('empty-settings').addEventListener('click', () => {
  const { leavesOut, before } = readSearch();
  document.getElementById('open-settings').click();
  if (!leavesOut) return;
  showPage('hide');
  // The filter does it now: the search goes on with the rest, "pasta" of "pasta without nuts".
  searchInput.value = before;
  state.query = before;
  apply();
});
allShown.querySelector('button').addEventListener('click', () => showAll(false));
