// ---------- the hint in the empty search bar ----------
//
// It says what can be searched for: "Search • try low fat". It stays the same while the search is
// open, and is another example each time it opens. They are the text searchExamples in i18n.go.

const hintExample = document.querySelector('.search-try');
const examplesIn = (lang) => textIn(lang, 'searchExamples').split('|');
let hintNumber = Math.floor(Math.random() * examplesIn('en').length);
function showHint() {
  hintExample.replaceChildren(...spansInLanguages((lang) => textIn(lang, 'searchTry').replace('%d', examplesIn(lang)[hintNumber % examplesIn(lang).length])));
}
function nextHint() {
  hintNumber++;
  showHint();
}
showHint();
