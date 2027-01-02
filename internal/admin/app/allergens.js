// decideAllergens makes the forms of the allergen names under Menus work: each sends what its name
// stands for, and the page then shows it decided. What is chosen or typed in another form meanwhile
// stays (see swap in live.js).
function decideAllergens() {
  const root = document.getElementById('live-allergens');
  const status = document.querySelector('.allergens-status');
  root.addEventListener('input', (e) => { e.target.form.dataset.edited = ''; });
  root.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    try {
      const response = await fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)), credentials: 'same-origin' });
      if (!response.ok && response.status !== 400) throw new Error(response.status);
      status.textContent = response.ok ? `Saved: ${form.dataset.name}` : `Not saved: ${(await response.text()).trim()}`;
      if (!response.ok) return;
      delete form.dataset.edited;
      await update();
    } catch {
      status.textContent = 'The server did not answer: reload the page';
    } finally {
      button.disabled = false;
    }
  });
}
