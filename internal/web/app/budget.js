// ---------- the budget ----------

const budgetSlider = document.getElementById('budget');
const budgetValue = document.getElementById('budget-value');
const overBelow = document.getElementById('over-below');

// Shows the budget in the sheet: the slider, its value and the tick box.
function showBudget() {
  budgetSlider.value = hasBudget() ? settings.budget : BUDGET_OFF;
  if (hasBudget()) budgetValue.textContent = `CHF ${settings.budget.toFixed(2)}`;
  else setText(budgetValue, 'noLimit');
  budgetSlider.setAttribute('aria-valuetext', hasBudget() ? budgetValue.textContent : textIn(language(), 'noLimit'));
  overBelow.checked = settings.overBelow === true;
  overBelow.disabled = !hasBudget();
}

// The dishes move between the two parts of each list as the budget or price group changes.
function applyBudget() {
  sortAllDishes();
  apply();
}

budgetSlider.addEventListener('input', () => {
  showAll(false);
  const value = Number(budgetSlider.value);
  if (value >= BUDGET_OFF) delete settings.budget;
  else settings.budget = value;
  showBudget();
  applyBudget();
  toTop();
});
budgetSlider.addEventListener('change', saveSettings);
overBelow.addEventListener('change', () => {
  showAll(false);
  settings.overBelow = overBelow.checked;
  saveSettings();
  apply();
});

function showTheme() {
  if (settings.theme === 'light' || settings.theme === 'dark') root.dataset.theme = settings.theme;
  else delete root.dataset.theme;
}

const FILTERS = ['diet', 'campuses', 'hide', 'open']; // which dishes show
const applySetting = {
  price: () => { showPrices(); applyBudget(); },
  theme: showTheme,
  lang: () => { showLanguage(); showBudget(); labelSelects(); fitControls(); },
  near: locate,
  search: showSearch,
  noFooter: () => root.toggleAttribute('data-no-footer', settings.noFooter === true),
  // Turned off, what was counted for the next report goes too.
  stats: () => { if (settings.stats === false) try { localStorage.removeItem(COUNTS_KEY); } catch { /* none kept */ } },
  openAll: () => { openAll(settings.openAll === true); lastLayout = ''; placeCards(); },
  // The dishes get taller or shorter, so the columns are laid out anew.
  protein: () => { showPrices(); lastLayout = ''; placeCards(); },
  // The dishes sorted again, with another value under their prices.
  goals: () => { showPrices(); lastLayout = ''; applyBudget(); },
  // Open dishes get shorter or taller, so the columns are laid out anew.
  hideNutrition: () => {
    root.toggleAttribute('data-hide-nutrition', settings.hideNutrition === true);
    showPrices(); // with or without the goal's value
    lastLayout = '';
    placeCards();
  },
};

// The button beside the settings opens the search bar, which stays open, on later visits too, until
// the button closes it. That also ends a search.
const searchButton = document.getElementById('open-search');
searchButton.setAttribute('aria-expanded', String(settings.search === true)); // boot.js has shown the bar
searchButton.addEventListener('click', () => {
  settings.search = settings.search !== true;
  saveSettings();
  moveSearch();
});

// showSearch shows the search bar, or takes it away, at once.
function showSearch() {
  endSearchMotion();
  placeSearch(settings.search === true);
  apply();
}
function placeSearch(open) {
  root.toggleAttribute('data-search', open);
  searchButton.setAttribute('aria-expanded', String(open));
  if (!open) clearSearch();
}

// moveSearch does the same for a tap on the button: a circle drops out of the button and stretches
// into the search bar, while the menus make room. Closing goes the other way, and a tap meanwhile
// turns it around where it is. The page is laid out only once, before it opens or after it has
// closed: until then the menus are only drawn elsewhere, which stays smooth on phones.
let searchMotion = null; // the animations running
function moveSearch() {
  const open = settings.search;
  searchButton.setAttribute('aria-expanded', String(open));
  if (open && !searchMotion) nextHint(); // not while it is still closing
  if (open || searchMotion) root.toggleAttribute('data-search', true);
  // What is typed goes on being searched for, or ends at once, before the bar has closed.
  const searched = state.query.trim() !== '';
  state.query = open ? searchInput.value : '';
  if (searched || state.query !== '') apply();
  if (!open && searched) toTop();
  if (!reduceMotion.matches) {
    if (searchMotion) searchMotion.forEach((animation) => animation.reverse());
    else searchMotion = searchAnimations(open);
    const motion = searchMotion;
    Promise.all(motion.map((animation) => animation.finished)).then(() => {
      if (motion !== searchMotion || open !== settings.search) return; // turned around meanwhile
      if (!open) placeSearch(false);
      measureBar();
      endSearchMotion();
    }, () => { /* ended by showSearch */ });
  } else {
    placeSearch(open);
  }
  // At once, within the tap: iPhones bring up the keyboard only then.
  if (open) searchInput.focus({ preventScroll: true });
  else searchInput.blur();
}

function endSearchMotion() {
  searchMotion?.forEach((animation) => animation.cancel());
  searchMotion = null;
  searchRow.style.height = '';
  // Back once the browser has laid the page out, or it would still scroll for the change.
  requestAnimationFrame(() => { if (!searchMotion) root.style.overflowAnchor = ''; });
}

// The animations of the search bar opening or closing, while it is laid out open. Opening, a circle
// first drops out of the button and then stretches; closing, the bar first shrinks to the circle,
// which then goes up into the button. All take as long, so that they can be turned around together.
const searchRow = searchInput.closest('.search-row');
const SEARCH_TIME = 440;
const searchTiming = (delay, duration, easing = 'cubic-bezier(0.3, 0, 0, 1)') => (
  { delay, duration, endDelay: SEARCH_TIME - delay - duration, easing, fill: 'both' });
function searchAnimations(open) {
  // The menus move by as much in every browser: some would scroll the page instead.
  root.style.overflowAnchor = 'none';
  const room = searchRow.offsetHeight;
  searchRow.style.height = `${room}px`; // whatever the height of the circle in it
  measureBar();
  const button = searchButton.getBoundingClientRect();
  const bar = searchInput.getBoundingClientRect();
  const { paddingLeft, paddingRight, borderRadius, color, backgroundColor } = getComputedStyle(searchInput);
  const height = open ? searchTiming(0, 280) : searchTiming(170, 270); // up and down
  const width = open ? searchTiming(100, 340) : searchTiming(0, 290);
  const menus = open ? searchTiming(0, SEARCH_TIME) : searchTiming(100, 340);
  const words = open ? searchTiming(170, 270, 'linear') : searchTiming(0, 130, 'linear');
  // From how it is closed to how it is open, or back.
  const move = (el, closed, opened, timing, more = {}) => el.animate(open ? [closed, opened] : [opened, closed], { ...timing, ...more });
  const shift = { transform: `translate(${button.left - bar.left}px, 0)` }; // with the bar's left end
  const before = { pseudoElement: '::before' };
  return [
    move(searchInput, { transform: `translateY(${button.top - bar.top}px)`, height: `${button.height}px` }, { transform: 'none', height: `${bar.height}px` }, height),
    move(searchInput,
      { marginLeft: `${button.left - bar.left}px`, width: `${button.width}px`, paddingLeft: 0, paddingRight: 0, borderRadius: `${button.height / 2}px`, backgroundColor: 'transparent' },
      { marginLeft: 0, width: `${bar.width}px`, paddingLeft, paddingRight, borderRadius, backgroundColor }, width),
    move(searchInput, { color: 'transparent' }, { color }, words),
    // The hint, and the prompt of a mode. Both are in the middle by a transform of their own.
    ...[[searchRow.querySelector('.search-hint'), {}], [searchInput.parentElement, before]].flatMap(([el, part]) => [
      move(el, { opacity: 0 }, { opacity: 1 }, words, part),
      move(el, shift, { transform: 'none' }, width, { ...part, composite: 'add' }),
    ]),
    ...[...document.querySelectorAll('main, .site-footer')].map((el) => move(el, { transform: `translateY(${-room}px)` }, { transform: 'none' }, menus)),
    // The glass behind the bar grows with it: the bar's own, or with every dish open the one above it.
    move(topbar, { bottom: `${room}px` }, { bottom: '0px' }, menus, before),
    move(document.querySelector('.bar-glass'), { height: `${80 + barHeight - room}px` }, { height: `${80 + barHeight}px` }, menus, before),
  ];
}

function clearSearch() {
  searchInput.value = '';
  state.query = '';
}

// Whether an on/off setting is on. Most are off until turned on; one marked
// data-default="on" (the usage reports) is on until turned off.
const switchOn = (group) => (group.dataset.default === 'on'
  ? settings[group.dataset.setting] !== false
  : settings[group.dataset.setting] === true);

// Shows the saved settings in the sheet's buttons.
function showSettingsSheet() {
  for (const group of dialog.querySelectorAll('[data-setting]')) {
    const key = group.dataset.setting;
    if (key === 'star' || key === 'goals') continue;
    if (group.matches('.switch')) {
      group.setAttribute('aria-checked', String(switchOn(group)));
      continue;
    }
    let value = key === 'lang' ? language() : settings[key];
    if (key === 'price' && !['staff', 'external'].includes(value)) value = 'student';
    if (key === 'diet' && !['vegetarian', 'vegan'].includes(value)) value = '';
    if (key === 'theme' && !['light', 'dark'].includes(value)) value = 'system';
    for (const b of group.querySelectorAll('button')) {
      b.setAttribute('aria-pressed', String(Array.isArray(value) ? value.includes(b.value) : b.value === value));
    }
  }
  showGoals();
  showStarredList();
  showBudget();
  syncSelects();
}

for (const group of dialog.querySelectorAll('[data-setting]')) {
  const key = group.dataset.setting;
  group.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    if (FILTERS.includes(key)) showAll(false); // the filter changed is to be seen
    if (group.matches('.switch')) {
      // An on/off setting.
      settings[key] = !switchOn(group);
      group.setAttribute('aria-checked', String(settings[key]));
      saveSettings();
      (applySetting[key] || apply)();
      if (FILTERS.includes(key)) toTop();
      return;
    }
    if (key === 'star') {
      // Unstarring from the list of starred dishes.
      const place = [...group.querySelectorAll('button')].indexOf(button);
      const byKey = button.matches(':focus-visible');
      button.remove();
      setStarred(button.value, false);
      // The keyboard goes on with the next one.
      if (byKey) (group.querySelectorAll('button')[place] ?? group.closest('.sheet-page').querySelector('.sheet-back')).focus();
      return;
    }
    if (key === 'goals') {
      pickGoal(button.value);
    } else if (Array.isArray(settings[key])) {
      // Several values: campuses, hidden allergens.
      const on = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(on));
      settings[key] = settings[key].filter((v) => v !== button.value);
      if (on) settings[key].push(button.value);
      showSummaries();
    } else {
      // One value: price, diet, language, theme.
      for (const b of group.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === button));
      settings[key] = button.value;
    }
    saveSettings();
    syncSelects();
    // The new language changes the length of the texts above the language setting; it
    // stays where it is, under the visitor's finger.
    if (key === 'lang') keepInPlace(document.getElementById('lang-setting'), applySetting.lang);
    else (applySetting[key] || apply)();
    if (FILTERS.includes(key)) toTop();
  });
}

// Runs change() and scrolls the sheet so that el stays where it was on screen.
function keepInPlace(el, change) {
  const before = el.getBoundingClientRect().top;
  change();
  dialog.scrollTop += el.getBoundingClientRect().top - before;
}
