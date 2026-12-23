// ---------- filtering ----------

const state = {
  meal: 'lunch', // "lunch" or "dinner"; start.js sets the first (firstMeal), once the filters can be read
  query: '',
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

// Lowercase and without accents, so "creme" finds "Crème". In the Informatiker mode, which
// writes ae for ä and _ between the words of a dish's name (see nerdText), "kürbis suppe" and
// "Kuerbis_Suppe" are the same, whether the page's text was rewritten yet or not.
const fold = (s) => (mode() ? asciiUmlauts(s).replaceAll('_', ' ') : s)
  .normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

// What the search looks in: each dish's name and description, in both languages. Built here
// from the page's text rather than sent by the server a second time.
const bothLanguages = (el) => {
  const spans = el.querySelectorAll('span[lang]');
  return spans.length ? [...spans].map((span) => span.textContent).join(' ') : el.textContent;
};
const buildSearchText = () => new Map([...document.querySelectorAll('.dish')].map((dish) => [dish,
  fold(`${bothLanguages(dish.querySelector('.name-text'))} ${bothLanguages(dish.querySelector('.dish-desc'))}`)]));
let searchText = buildSearchText();

// No campus selected in the settings means all campuses.
const campusMatches = (campus) => settings.campuses.length === 0 || settings.campuses.includes(campus);

function dietMatches(diet) {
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
  if (!hasBudget() || dish.byWeight) return false;
  return parseFloat(dish[priceGroup()]) > settings.budget;
}
const overBudget = (dish) => tooDear(dish.dataset);

// Whether a dish shows with the settings: its diet, its allergens and the budget.
const fitsSettings = (dish) => !allergenHidden(dish) && dietMatches(dish.diet) && (!tooDear(dish) || settings.overBelow === true);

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

function apply() {
  const query = fold(state.query.trim());
  const openNow = settings.open === true && isToday;
  let shown = 0;
  let starredHits = 0;

  for (const card of cards) {
    const campusOk = campusMatches(card.dataset.campus);
    const openOk = !openNow || isOpen(card.dataset.hours);
    const nameHit = query !== '' && fold(card.dataset.name).includes(query);
    let visibleDishes = 0;

    for (const list of card.querySelectorAll('.dishes')) {
      const active = list.dataset.meal === state.meal;
      list.hidden = !active;
      let overShown = false;
      for (const dish of dishesOf(list)) {
        const allergenOk = !allergenHidden(dish.dataset);
        if (campusOk && allergenOk && dish.hasAttribute('data-starred')) starredHits++;
        const over = overBudget(dish);
        const ok = fitsSettings(dish.dataset)
          && (query === '' || nameHit || searchText.get(dish).includes(query));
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

    card.hidden = !(campusOk && openOk && visibleDishes > 0);
    if (!card.hidden) shown++;
  }

  document.getElementById('no-results').hidden = shown > 0 || cards.length === 0;
  // It isn't the filters' doing if no canteen serves the meal that day.
  const served = cards.some((card) => card.querySelector(`.dishes[data-meal="${state.meal}"] .dish`));
  setText(document.getElementById('no-results-text'), served ? 'noResults' : state.meal === 'dinner' ? 'noneDinner' : 'noneLunch');
  notice('starred-hits', starredHits === 1 ? 'starredTodayOne' : 'starredToday', starredHits);

  for (const button of document.querySelectorAll('[data-meal-button]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mealButton === state.meal));
  }
  showNotServing();
  showUpcoming();
  placeCards();
}
