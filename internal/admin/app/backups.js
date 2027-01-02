// recover makes the buttons of the backups under Data work: a click starts the work on the server,
// which says in the section how it goes. Until it is done, no other can be started. sure asks before a
// restore (see askToSlide).
function recover(sure) {
  const root = document.getElementById('live-backups');
  const say = (text) => { root.querySelector('.backups-status').textContent = text; };
  const setBusy = (busy) => {
    for (const b of root.querySelectorAll('button[data-backup]')) b.disabled = busy;
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let watching = false;

  // watch waits until nothing runs, then shows how it went. While the server restarts at the end of
  // a restore, it doesn't answer: that may take a minute.
  async function watch(restoring = false) {
    if (watching || !root.querySelector('.backups')) return;
    watching = true;
    let silent = 0; // since when the server doesn't answer
    try {
      for (;;) {
        setBusy(true);
        try {
          const response = await fetch('/admin/manage.json', { cache: 'no-store', credentials: 'same-origin' });
          if (!response.ok) throw new Error(response.status);
          const { backup } = await response.json();
          silent = 0;
          restoring ||= backup === 'restore';
          if (!backup) break;
        } catch (err) {
          silent ||= Date.now();
          if (Date.now() - silent > (restoring ? 90000 : 10000)) throw err;
        }
        await wait(700);
      }
      if (restoring) location.reload(); // everything on the page may be another
      else await update();
    } catch {
      say('The server did not answer: reload the page');
    } finally {
      watching = false;
      setBusy(false);
    }
  }

  root.addEventListener('click', async (e) => {
    const button = e.target.closest('button[data-backup]');
    if (!button || button.disabled) return;
    const { backup: what, name = '', when } = button.dataset;
    if (what === 'restore' && !await sure({
      title: 'Restore this backup?', label: 'Slide to restore',
      text: `Everything goes back to ${when}: all statistics and decisions on allergen names since then are replaced. The server restarts, so the site is away for a few seconds.`,
    })) return;
    setBusy(true);
    try {
      const response = await fetch('/admin/backup', { method: 'POST', body: new URLSearchParams({ do: what, name }), credentials: 'same-origin' });
      if (!response.ok && response.status !== 409 && response.status !== 400) throw new Error(response.status);
      if (!response.ok) {
        say(`Not started: ${(await response.text()).trim()}`);
        setBusy(false);
        return;
      }
    } catch {
      say('The server did not answer: reload the page');
      setBusy(false);
      return;
    }
    say({ make: 'Making a backup, and checking it…', check: `Checking the backup of ${when}…`, restore: `Restoring the backup of ${when}: the server restarts…` }[what]);
    watch(what === 'restore');
  });
  // Something may run already, started before the page was opened or in another tab.
  const look = () => { if (root.querySelector('[data-doing]')) watch(); };
  root.addEventListener('swapped', look);
  look();
}
