// ---------- what's new ----------
//
// After an update, the first time the site opens a window lists the highlights of the releases
// since the visitor's last visit: the new features the changelog marks as such (see
// changelog.go), not the others, nor the fixes. Only once per update, and not with "Tell me about new
// features" turned off. A new visitor isn't told: the welcome tip is enough for a first day.
// The last release seen is kept in this browser only, in localStorage "mp-news". A visitor
// from before the changelog existed saw NEWS_BEFORE.

const NEWS_KEY = 'mp-news';
const NEWS_BEFORE = '1.3.0';
const newsSheet = document.getElementById('news');

// compareVersions is negative, 0 or positive as a is before, the same as or after b, both
// like "1.3.1".
function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}
const isVersion = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v);

// With all site data blocked, nothing can be remembered: every release counts as seen, or the window
// would open on each visit.
function readNewsSeen() {
  try { return localStorage.getItem(NEWS_KEY); } catch { return body.dataset.release; }
}
function saveNewsSeen(version) {
  try { localStorage.setItem(NEWS_KEY, version); } catch { /* told again */ }
}

// The highlights of the releases after seen, up to the running one, newest first.
const highlightsSince = (seen) => [...dialog.querySelectorAll('.change[data-version]')]
  .filter((change) => compareVersions(change.dataset.version, seen) > 0)
  .flatMap((change) => [...change.querySelectorAll('li[data-highlight]')]);

// Called once the page is set up, after showTips.
function showNews() {
  const current = body.dataset.release;
  if (!isVersion(current)) return; // a development build
  let seen = readNewsSeen();
  if (!isVersion(seen)) {
    if (!tipDone('welcome')) { // a new visitor
      saveNewsSeen(current);
      return;
    }
    seen = NEWS_BEFORE;
  }
  // A saved page from before an update may open offline: it doesn't take back what was seen.
  if (compareVersions(current, seen) <= 0) return;
  const features = highlightsSince(seen);
  // Not over a shared dish, which the visitor came for: next time.
  if (features.length && settings.news !== false && new URLSearchParams(location.search).has('dish')) return;
  saveNewsSeen(current);
  if (features.length === 0 || settings.news === false) return;
  newsSheet.querySelector('.news-list').replaceChildren(...features.map((li) => li.cloneNode(true)));
  openSheet(newsSheet);
}

closesSheet(newsSheet, document.getElementById('close-news'));
swipeCloses(newsSheet);
document.getElementById('news-ok').addEventListener('click', () => closeSheet(newsSheet));
document.getElementById('news-all').addEventListener('click', async () => {
  await closeSheet(newsSheet);
  openSheet(dialog);
  fitControls();
  showPage('changes', document.getElementById('open-settings'));
});
