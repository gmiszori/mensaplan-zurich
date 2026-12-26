// ---------- favourites and stars ----------

searchInput.addEventListener('input', (e) => {
  state.query = e.target.value;
  apply();
  toTop();
  // Safari then scrolls for the cursor, as if the search bar were still where it was on the page.
  requestAnimationFrame(toTop);
});
// The matches show while typing: Enter only puts the phone's keyboard away. (Not the one that ends
// writing a word with an input method.)
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) searchInput.blur();
});

// Favourite canteens and starred dishes are saved right away and move into place.
grid.addEventListener('click', (e) => {
  const favourite = e.target.closest('[data-favourite]');
  if (favourite) {
    const id = favourite.closest('.canteen').dataset.id;
    const on = favourite.getAttribute('aria-pressed') !== 'true';
    favourite.setAttribute('aria-pressed', String(on));
    settings.fav = settings.fav.filter((x) => x !== id);
    if (on) settings.fav.push(id);
    saveSettings();
    flip(cards, placeCards, favourite.closest('.canteen'));
    return;
  }
  const nutrition = e.target.closest('[data-nutrition-toggle]');
  if (nutrition) {
    toggleNutrition(nutrition);
    return;
  }
  const share = e.target.closest('[data-share]');
  if (share) {
    shareDish(share);
    return;
  }
  const star = e.target.closest('[data-star]');
  if (star) {
    const dish = star.closest('.dish');
    const name = language() === 'de' ? dish.dataset.nameDe || dish.dataset.name : dish.dataset.name;
    setStarred(name, star.getAttribute('aria-pressed') !== 'true', dishKeys(dish), dish);
  }
});
