// ---------- using the site as an app ----------
//
// On phones and tablets the settings offer to add the site to the home screen, from where
// it opens full screen (see manifest.json). Chrome on Android can do that itself: it offers
// it with the beforeinstallprompt event, and the button then opens Chrome's own dialog.
// Everywhere else the button opens a sheet that shows how. Once the site runs from the home
// screen, the entry is gone.

const appSetting = document.getElementById('app-setting');
const installSheet = document.getElementById('install');
// iPads report themselves as Macs, but Macs have no touch screen.
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(navigator.userAgent);
const runsAsApp = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let installPrompt = null;

// Every browser on an iPhone or iPad deletes what a site saved after 7 days without a visit (see
// tips.js); the texts name Safari only in Safari. Android's don't, so there they only say what
// else the app is good for.
const inSafari = / Version\/.* Safari\//.test(navigator.userAgent) && !/(OPT|DuckDuckGo|Ddg|YaBrowser)\//.test(navigator.userAgent);
const browserKind = !isIOS ? 'android' : inSafari ? 'safari' : 'ios';
// showBrowserTexts shows, of the texts in el that are for one kind of browser, this one's.
function showBrowserTexts(el) {
  for (const text of el.querySelectorAll('[data-browser]')) text.hidden = text.dataset.browser !== browserKind;
}
showBrowserTexts(appSetting);

function showAppSetting() {
  appSetting.hidden = runsAsApp || !(isIOS || isAndroid);
  appSetting.querySelector('[data-guide]').hidden = installPrompt !== null;
  appSetting.querySelector('[data-prompt]').hidden = installPrompt === null;
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // no install banner of Chrome's own: the settings offer it
  installPrompt = e;
  showAppSetting();
});
window.addEventListener('appinstalled', () => { appSetting.hidden = true; });

document.getElementById('app-install').addEventListener('click', () => {
  if (installPrompt) {
    installPrompt.prompt();
    installPrompt = null; // usable once; Chrome sends a new one if the visitor said no
    showAppSetting();
    return;
  }
  for (const steps of installSheet.querySelectorAll('[data-os]')) {
    steps.hidden = steps.dataset.os !== (isIOS ? 'ios' : 'android');
  }
  openSheet(installSheet);
});
closesSheet(installSheet, document.getElementById('close-install'));
swipeCloses(installSheet);

// Browsers may delete what a site saved: when the device runs out of storage (all of them, though
// rarely), and those on iPhones and iPads after 7 days without a visit. This asks them not to. Chrome decides by itself (it agrees for a site
// that is used often or installed), and so does Safari, which mostly agrees only for the app on
// the home screen: hence the tip to add it there (see tips.js). Firefox isn't asked, as it would
// bother the visitor with a question.
if (!/Firefox\//.test(navigator.userAgent)) navigator.storage?.persist?.().catch(() => { /* not granted */ });
