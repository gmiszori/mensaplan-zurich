// askToSlide returns what asks before something that takes effect at once and for everyone, and answers
// true once the slider was moved to its end. Let go before, it goes back. Only its knob can be taken
// hold of (see .slide in admin.css), so no click or tap says yes. By keyboard, the arrow keys move it,
// but no single key goes to the end.
function askToSlide() {
  const box = document.getElementById('slide-question');
  const slider = box.querySelector('input');
  const move = (to) => {
    slider.value = to;
    slider.parentElement.style.setProperty('--slid', to / 100);
  };
  let held = false;
  let yes = false;
  slider.addEventListener('pointerdown', () => { held = true; });
  slider.addEventListener('keydown', (e) => { if (e.key === 'End') e.preventDefault(); });
  slider.addEventListener('input', () => move(slider.value));
  slider.addEventListener('change', () => { // let go, or a key
    if (slider.value === slider.max) {
      yes = true;
      box.close();
    } else if (held) move(0);
    held = false;
  });
  box.querySelector('#slide-cancel').addEventListener('click', () => box.close());
  box.addEventListener('click', (e) => { if (e.target === box && !held) box.close(); }); // beside it
  return ({ title, text, label }) => new Promise((resolve) => {
    yes = false;
    held = false;
    move(0);
    for (const [id, words] of Object.entries({ title, text, label })) document.getElementById(`slide-${id}`).textContent = words;
    box.addEventListener('close', () => resolve(yes), { once: true });
    box.showModal();
  });
}
