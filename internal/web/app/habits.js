// ---------- which canteens the visitor usually looks at ----------
//
// Many people eat in one place on Mondays and in another on Thursdays. So each dish tapped open
// gives its canteen points for the weekday and the meal of its menu, and the canteens with more of
// them come first on that weekday (see rankCards):
//   - a canteen gets HABIT_POINT once a day for a menu, however many of its dishes are opened, and a
//     little more (HABIT_MORE) for each further dish, up to five: one eats there once;
//   - half of that for a menu of a coming day: a look ahead says less than one before lunch;
//   - more, the further down the canteen is: those at the top are opened more just for being there;
//   - all points halve every HABIT_HALF_LIFE days, so a new habit takes over.
// A canteen opened on a single day only counts for nothing yet: that may have been curiosity.
//
// The points are in localStorage "mp-habits": { v, at: the day they were last brought up to date,
// canteens: { id: { days: on how many days it was opened (up to 2), last: the last of them,
// points: { "thu-lunch": 2.7 } } }, today: { "2026-12-24|lunch|id": dishes opened } }, the last only
// for the day in at. They are never sent anywhere, nor synced.

const HABITS_KEY = 'mp-habits';
const HABIT_POINT = 1;
const HABIT_MORE = 0.1;
const HABIT_DISHES = 5;
const HABIT_AHEAD = 0.5;
const HABIT_PLACE = 0.1; // more for each canteen above it, up to
const HABIT_PLACE_MOST = 0.5;
const HABIT_HALF_LIFE = 30; // days
const HABIT_LEAST = 0.05; // less is forgotten
// What the points count on a day: those of its weekday and meal, those of the meal on other weekdays,
// and all others.
const HABIT_SAME = 3;
const HABIT_SAME_MEAL = 1;
const HABIT_OTHER = 0.3;

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const weekdayOf = (date) => WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];

// readHabits reads the points as they are worth on the day today.
function readHabits(today = zurichDate()) {
  const habits = { v: 1, at: today, canteens: {}, today: {} };
  const worth = (at) => {
    const days = (Date.parse(today) - Date.parse(at)) / 86400000;
    return days > 0 ? 0.5 ** (days / HABIT_HALF_LIFE) : 1;
  };
  try {
    const saved = JSON.parse(localStorage.getItem(HABITS_KEY)) ?? habitsBefore();
    const factor = worth(saved.at);
    for (const [id, canteen] of Object.entries(saved.canteens ?? {})) {
      const points = Object.entries(canteen.points ?? {})
        .filter(([, n]) => typeof n === 'number' && n * factor >= HABIT_LEAST).map(([key, n]) => [key, n * factor]);
      if (points.length) habits.canteens[id] = { days: canteen.days, last: canteen.last, points: Object.fromEntries(points) };
    }
    if (saved.at === today) habits.today = { ...saved.today };
  } catch { /* unreadable: start again */ }
  return habits;
}

// habitsBefore are the counts of version 2.0: how often dishes of each canteen were opened, not when.
// They count a little on every day, so that their order stays until there are points.
const OPENS_KEY = 'mp-opens';
function habitsBefore() {
  const saved = JSON.parse(localStorage.getItem(OPENS_KEY)) ?? {};
  return { at: saved.at, canteens: Object.fromEntries(Object.entries(saved.counts ?? {}).filter(([, n]) => n > 0)
    .map(([id, n]) => [id, { days: 2, points: { any: (3 * n) / (n + 3) } }])) };
}

// addHabit gives a canteen its points for a dish opened on the day habits.at, on the menu of date
// and meal, with above canteens shown above it.
function addHabit(habits, { id, date, meal, above }) {
  if (date < habits.at) return; // a saved page of a day that has passed
  const menu = `${date}|${meal}|${id}`;
  const dishes = habits.today[menu] ?? 0;
  if (dishes >= HABIT_DISHES) return;
  habits.today[menu] = dishes + 1;
  const canteen = habits.canteens[id] ??= { days: 0, last: '', points: {} };
  if (canteen.last !== habits.at) {
    canteen.days = Math.min(2, canteen.days + 1);
    canteen.last = habits.at;
  }
  const key = `${weekdayOf(date)}-${meal}`;
  canteen.points[key] = (canteen.points[key] ?? 0) + (dishes === 0 ? HABIT_POINT : HABIT_MORE)
    * (date > habits.at ? HABIT_AHEAD : 1) * (1 + Math.min(HABIT_PLACE_MOST, above * HABIT_PLACE));
}

// habitScore is what a canteen's points are worth for the order on a day and meal.
function habitScore(canteen, date, meal) {
  if (!canteen || canteen.days < 2) return 0;
  const now = `${weekdayOf(date)}-${meal}`;
  let score = 0;
  for (const [key, n] of Object.entries(canteen.points)) {
    if (key === now) score += HABIT_SAME * n;
    else score += (key === 'any' || key.endsWith(`-${meal}`) ? HABIT_SAME_MEAL : HABIT_OTHER) * n;
  }
  return score;
}

// The order uses the points the page opened with: no canteen moves while the visitor opens dishes.
const habitsAtStart = readHabits();
function usualCanteens(date, meal) {
  const scores = new Map();
  return (id) => {
    if (!scores.has(id)) scores.set(id, habitScore(habitsAtStart.canteens[id], date, meal));
    return scores.get(id);
  };
}

const habitDishes = new Set(); // opened since the page was: opening one again adds nothing
function countHabit(dish) {
  const card = dish.closest('.canteen');
  const { meal } = dish.closest('.dishes').dataset;
  // By name: switching days or new menus put other elements in the page.
  const opened = [body.dataset.date, meal, card.dataset.id, dish.dataset.name].join('|');
  if (habitDishes.has(opened)) return;
  habitDishes.add(opened);
  // Read again: another tab may have added some.
  const habits = readHabits();
  addHabit(habits, {
    id: card.dataset.id, date: body.dataset.date, meal,
    above: rankCards().filter((c) => !c.hidden).indexOf(card),
  });
  try {
    localStorage.setItem(HABITS_KEY, JSON.stringify(habits));
    localStorage.removeItem(OPENS_KEY);
  } catch { /* storage full or off: the order just doesn't learn */ }
}
