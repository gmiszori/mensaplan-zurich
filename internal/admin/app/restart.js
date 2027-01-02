// restart makes the button under Server work: once the slider says yes (sure, see askToSlide), the server
// stops, and the page loads again as soon as another start of it answers.
function restart(sure) {
  const button = document.getElementById('restart');
  if (!button) return;
  const status = document.querySelector('.restart-status');
  const started = async () => {
    const response = await fetch('/admin/manage.json', { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) throw new Error(response.status);
    return (await response.json()).started;
  };
  button.addEventListener('click', async () => {
    if (!await sure({
      title: 'Restart the server?', label: 'Slide to restart',
      text: 'The site is away for a few seconds, for everyone. Nothing is lost.',
    })) return;
    button.disabled = true;
    try {
      const before = await started();
      const response = await fetch('/admin/restart', { method: 'POST', credentials: 'same-origin' });
      if (!response.ok && response.status !== 409) throw new Error(response.status);
      if (!response.ok) {
        status.textContent = `Not restarted: ${(await response.text()).trim()}`;
        button.disabled = false;
        return;
      }
      status.textContent = 'Restarting…';
      for (const asked = Date.now(); Date.now() - asked < 90000;) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (await started().catch(() => before) !== before) {
          location.reload();
          return;
        }
      }
      throw new Error('not back');
    } catch {
      status.textContent = 'The server did not answer: reload the page';
      button.disabled = false;
    }
  });
}
