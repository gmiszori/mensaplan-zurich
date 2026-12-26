// ---------- what matters to the visitor ----------
//
// In the settings, visitors pick up to MAX_GOALS goals (see GOALS in base.js), the most important
// first. Each canteen's dishes are then sorted by them (see sortDishes in motion.js).
//
// For each goal, a dish gets the number of the day's dishes it beats, a tie counting half. That
// puts francs, grams and calories on one scale, and compares with all the day's canteens: of two
// dishes that hardly differ, neither gets much more. The first goal counts GOAL_WEIGHTS[0] times,
// the second GOAL_WEIGHTS[1] times. All the dishes of the meal count, also those the filters hide,
// so a filter doesn't change the order.
//
// Behind the others go very small dishes (below SMALL_DISH calories: a soup would win every time
// for who eats light or cheap), and last those that can't be compared: without the values a goal
// needs, without a price, or sold by weight.

const GOAL_WEIGHTS = [3, 2];
const SMALL_DISH = 300;

// The value of a dish a goal goes by, for its portion (or its price in the visitor's price
// group), negative where less is better; null if it isn't known. dish is its dataset, or the same
// from a saved page.
function goalValue(dish, goal) {
  const { at, less } = GOALS[goal];
  const value = parseFloat(at === undefined ? dish[priceGroup()] : (dish.portion || '').split(' ')[at]);
  if (Number.isNaN(value) || (at === undefined && value <= 0)) return null;
  return less ? -value : value;
}

// How many of the values (sorted, value among them) value beats. Halves add up exactly, so dishes
// that are as good keep the menu's order.
function beaten(values, value) {
  const first = values.indexOf(value);
  return first + (values.lastIndexOf(value) - first) / 2;
}

// scoreDishes gives each of a meal's dishes its place for sortDishes: { group, score }, the lowest
// group and in it the highest score first. null without goals.
function scoreDishes(meal) {
  const { goals } = settings;
  if (goals.length === 0) return null;
  const dishes = [...document.querySelectorAll(`.dishes[data-meal="${meal}"] > .dish`)].map((dish) => {
    const values = goals.map((goal) => goalValue(dish.dataset, goal));
    return { dish, values, known: !dish.dataset.byWeight && values.every((value) => value !== null) };
  });
  const known = dishes.filter((d) => d.known);
  const all = goals.map((_, i) => known.map((d) => d.values[i]).sort((a, b) => a - b));
  return new Map(dishes.map((d) => {
    if (!d.known) return [d.dish, { group: 2, score: 0 }];
    const small = parseFloat(d.dish.dataset.portion) < SMALL_DISH; // the calories come first in it
    return [d.dish, {
      group: small ? 1 : 0,
      score: d.values.reduce((sum, value, i) => sum + GOAL_WEIGHTS[i] * beaten(all[i], value), 0),
    }];
  }));
}

// Under the price, a dish shows its value for the first goal that is a nutrition value, so the
// order explains itself, or those a search asks about; not while nutrition values are hidden.
function goalTexts(dish) { // its dataset, or the same from a saved page
  if (settings.hideNutrition === true || dish.byWeight) return [];
  const searched = searchGoals(readSearch());
  const goals = searched.length ? searched : settings.goals.filter((g) => GOALS[g].at !== undefined).slice(0, 1);
  return goals.flatMap((goal) => {
    const value = goalValue(dish, goal);
    if (value === null) return [];
    const el = Object.assign(document.createElement('span'), { className: 'goal-value' });
    setText(el, GOALS[goal].text, GOALS[goal].text === 'goalSaltValue' ? Math.abs(value).toFixed(1) : Math.round(Math.abs(value)));
    return [el];
  });
}
function showGoalValue(dish) {
  for (const el of dish.querySelectorAll('.goal-value')) el.remove();
  dish.querySelector('.price-value').parentElement.append(...goalTexts(dish.dataset));
}

// ---- the page in the settings ----

const goalList = document.querySelector('#settings [data-setting="goals"]');

// The chosen goals carry their place, 1 or 2 (see app.css).
function showGoals() {
  for (const row of goalList.querySelectorAll('button')) {
    const place = settings.goals.indexOf(row.value) + 1;
    row.setAttribute('aria-pressed', String(place > 0));
    if (place > 0) row.dataset.place = place;
    else delete row.dataset.place;
  }
  showSummaries();
}

// A tap adds a goal behind the one chosen, or takes it out. With both places taken, it takes the
// second one's; fewer and more calories take each other's.
function pickGoal(goal) {
  const { goals } = settings;
  const sameValue = (g) => GOALS[g].at === GOALS[goal].at;
  if (goals.includes(goal)) settings.goals = goals.filter((g) => g !== goal);
  else if (goals.some(sameValue)) settings.goals = goals.map((g) => (sameValue(g) ? goal : g));
  else settings.goals = [...goals.slice(0, MAX_GOALS - 1), goal];
  showGoals();
}
