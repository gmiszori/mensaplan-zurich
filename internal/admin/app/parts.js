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
    part.dispatchEvent(new Event('shown'));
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
