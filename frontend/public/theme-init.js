/* Sets the theme before the first paint (issue #429). A blocking script in the head, from the same origin because the
 * production CSP is script-src 'self'. The choice (system, light or dark) is read from this device's storage; System
 * follows the system setting. frontend/src/app/theme-mode.ts holds the same key and colours and is tested against this file. */
(function () {
  var colours = { light: '#0077b6', dark: '#0e141b' };
  var choice = 'system';
  try {
    var saved = window.localStorage.getItem('bms.theme');
    if (saved === 'light' || saved === 'dark') choice = saved;
  } catch (e) {}
  var dark = choice === 'dark';
  if (choice === 'system') {
    try {
      dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch (e) {}
  }
  var theme = dark ? 'dark' : 'light';
  var root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', colours[theme]);
  // The app loads again for a new version (issue #1519): the cover the old page ended on is there from the first paint. It is taken away
  // by src/app/update-cover.ts, and by itself after 8 seconds should the app's own script never come.
  try {
    var at = Number(JSON.parse(window.sessionStorage.getItem('bms.updateCover') || '{}').at);
    if (at && Math.abs(Date.now() - at) < 30000) {
      root.setAttribute('data-updating', '');
      setTimeout(function () {
        root.removeAttribute('data-updating');
      }, 8000);
    }
  } catch (e) {}
})();
