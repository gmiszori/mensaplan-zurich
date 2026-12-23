// showParts shows one part of the page at a time: the one the address names (#menus), or that has
// the section it names (#h-fetch), else the first. The links at the top lead to the parts, those in
// the page to sections. Until then, and without JavaScript, admin.css shows all of them.
function showParts() {
  const parts = [...document.querySelectorAll('.part')];
  const links = [...document.querySelectorAll('.tabs a')];
  const show = () => {
    const target = document.getElementById(location.hash.slice(1));
    const part = target?.closest('.part') || parts[0];
    for (const p of parts) p.classList.toggle('shown', p === part);
    for (const a of links) {
      if (a.hash === `#${part.id}`) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    if (target && target !== part && part.contains(target)) target.scrollIntoView({ block: 'start' });
    else window.scrollTo(0, 0);
  };
  window.addEventListener('hashchange', show);
  // A link to where the address leads already: back to its top.
  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[href^="#"]');
    if (!link || e.metaKey || e.ctrlKey || e.shiftKey || link.hash !== location.hash) return;
    e.preventDefault();
    show();
  });
  show();
}

// pickFeature makes the features choose what the chart beside them shows: each day's reports split
// by the feature's values. The first is shown until another is chosen.
function pickFeature(timeline) {
  const list = document.getElementById('live-shares'); // its features are replaced by swap
  const features = () => [...list.querySelectorAll('.feature')];
  const title = timeline.root.querySelector('.chart-title');
  let field;
  timeline.pick = (f) => {
    const parts = (f.values[field] || []).map((value) => ({ value, counts: f.counts[`${field}=${value}`] || [] }));
    // A day's total is its reports with any of the values: null where nothing was recorded.
    const total = f.reports.map((_, i) => (parts.some((p) => p.counts[i] != null) ? parts.reduce((n, p) => n + (p.counts[i] ?? 0), 0) : null));
    return { start: f.start, total, parts };
  };
  const mark = () => {
    for (const b of features()) b.setAttribute('aria-pressed', String(b.dataset.field === field));
  };
  const choose = (button, shown = true) => {
    field = button.dataset.field;
    mark();
    title.textContent = button.dataset.label;
    timeline.charts[0].name = button.dataset.label;
    // The chart has the colours of the feature's own bar.
    timeline.root.classList.remove('kind-choice', 'kind-yes', 'kind-amount');
    timeline.root.classList.add([...button.classList].find((c) => c.startsWith('kind-')));
    if (timeline.raw) timeline.setData(timeline.pick(timeline.raw));
    // On narrow screens the chart is above most features: bring it into view, by no more than needed.
    const r = timeline.root.getBoundingClientRect();
    if (shown && (r.top < 0 || r.bottom > window.innerHeight)) {
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      timeline.root.scrollIntoView({ behavior: still ? 'instant' : 'smooth', block: 'nearest' });
    }
  };
  list.addEventListener('click', (e) => {
    const button = e.target.closest('.feature');
    if (button) choose(button);
  });
  list.addEventListener('swapped', mark);
  choose(list.querySelector('[data-field="app"]') || features()[0], false);
}
