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
  cover(root);

  /* The cover of an update, from the first paint of the page that loads (issues #1519 and #1622): the old page ended on it and left a mark. A
   * browser with no service worker in charge also gets it when it opens another build than the last one it ran, since every file then comes
   * over the network. src/app/update-cover.ts takes it away once a screen is there; until then this says what is true (update-cover.css
   * has the looks, index.html the words). An ordinary opening never shows it. */
  function cover(root) {
    var KEY = 'bms.updateCover';
    var MARK_MS = 120000; // A page on slow internet may take this long to come.
    var SLOW_MS = 10000; // SLOW_AFTER of update-progress.ts
    var GIVE_UP_MS = 180000;
    var ASIDE_MS = 4000; // DEAD_LOOKS of src/offline/readiness.ts
    var NEW_WORKER_MS = 10000; // the same there
    var TAKES_OVER_MS = 3000; // the same there
    var build = '';
    var mark = null;
    var ranHere = null;
    try {
      build = document.querySelector('meta[name="bms-build"]').getAttribute('content') || '';
    } catch (e) {}
    try {
      mark = JSON.parse(window.sessionStorage.getItem(KEY) || 'null');
    } catch (e) {}
    try {
      ranHere = window.localStorage.getItem('bms.lastBuild');
    } catch (e) {}
    var marked = Boolean(mark && mark.at && Math.abs(Date.now() - mark.at) < MARK_MS);
    var fromPhone = Boolean(navigator.serviceWorker && navigator.serviceWorker.controller);
    if (!marked && (fromPhone || !build || !ranHere || ranHere === build)) return;

    var opening = marked ? mark.from !== build : true;
    var trouble = '';
    // Every file of a build is on the phone before its worker takes over from another one (ADR-150), so the bar stays full.
    var whole = opening && fromPhone;
    var stands = function () {
      var now = root.getAttribute('data-updating');
      return now !== null && now !== 'done';
    };
    var say = function (now) {
      trouble = now;
      root.setAttribute('data-update-now', [opening && 'opening', whole && 'whole', trouble].filter(Boolean).join(' '));
    };
    root.setAttribute('data-updating', '');
    ownIcon();
    say('');

    /** The business's own icon in the place of the app's (#1672, src/app/business-icon.ts), as the cover is read and so before it is painted. */
    function ownIcon() {
      var src = '';
      try {
        src = JSON.parse(window.localStorage.getItem('bms.businessIcon') || '{}').src;
      } catch (e) {}
      if (typeof src !== 'string' || src.indexOf('data:image/png;base64,') !== 0) return;
      var watch = new MutationObserver(function () {
        var icon = document.querySelector('#update-cover img');
        if (!icon) return;
        watch.disconnect();
        // One that cannot be drawn gives way to the app's own.
        icon.onerror = function () {
          icon.onerror = null;
          icon.src = '/icon.svg';
        };
        icon.src = src;
      });
      watch.observe(root, { childList: true, subtree: true });
    }

    var again = function () {
      try {
        // Marked anew: the page that comes goes on under this cover.
        window.sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), from: mark ? mark.from : ranHere, to: mark && mark.to, y: mark && mark.y }));
      } catch (e) {}
      window.location.reload();
    };
    /** The same round the worker (issue #1747): what comes through it may be what does not come. One that says nothing at all gets a new one in its
     * place, as reviveWorker of src/offline/readiness.ts does: the page would never load through it. Its registration and all that is saved stay. */
    var goRound = function () {
      var sw = navigator.serviceWorker;
      var worker = sw && sw.controller;
      var gone = false;
      // The press is seen: the words and the button of the trouble go.
      say('');
      var go = function () {
        if (!gone) again();
        gone = true;
      };
      try {
        var line = new MessageChannel();
        line.port1.onmessage = go;
        worker.postMessage({ type: 'BMS_STEP_ASIDE' }, [line.port2]);
      } catch (e) {
        // No worker in charge.
        return go();
      }
      setTimeout(function () {
        if (gone) return;
        // Another tab was first.
        if (sw.controller !== worker) return go();
        sw.addEventListener('controllerchange', go);
        setTimeout(go, NEW_WORKER_MS);
        sw.register(new URL(worker.scriptURL).search ? '/sw.js' : '/sw.js?again', { scope: '/' }).then(function (reg) {
          var next = reg.installing || reg.waiting;
          var look = function () {
            if (next.state === 'installed') setTimeout(go, TAKES_OVER_MS);
          };
          if (!next) return;
          next.addEventListener('statechange', look);
          look();
        }).catch(go);
      }, ASIDE_MS);
    };
    /** The app's own script has not begun: its files are still on their way. */
    var starting = function () {
      return root.getAttribute('data-updating') === '';
    };
    var slow = false;
    var missing = false; // A file did not come.
    var gaveUp = false;
    var fail = function () {
      // With no network it goes on by itself, as its words say. After three minutes there is a button too: some browsers say that there
      // is no internet when there is.
      say(navigator.onLine === false ? (gaveUp ? 'offline again' : 'offline') : 'failed');
      if (trouble === 'offline') return;
      var button = document.querySelector('#update-cover button');
      if (button) button.focus();
    };
    var waiting;
    /** Back online after files did not come: by itself, and like every reload by itself once a minute at most (stale-app.tsx, claimReload). */
    var goOn = function () {
      if (!starting() || navigator.onLine === false) return;
      var left = 0;
      try {
        left = Math.min(60000, 60000 - (Date.now() - Number(window.sessionStorage.getItem('bms.staleReloadAt') || 0)));
        if (left <= 0) {
          var now = String(Date.now());
          window.sessionStorage.setItem('bms.staleReloadAt', now);
          // One that is not kept is not counted, and would go round and round.
          if (window.sessionStorage.getItem('bms.staleReloadAt') !== now) return fail();
        }
      } catch (e) {
        return fail();
      }
      if (left <= 0) return again();
      say(slow ? 'slow' : '');
      clearTimeout(waiting);
      waiting = setTimeout(goOn, left);
    };
    var network = function () {
      if (!stands()) return;
      var off = navigator.onLine === false;
      // What was on its way as the network went never comes, and not every browser says so.
      if (off && starting() && !fromPhone) missing = true;
      if (off && gaveUp) return fail();
      if (off && (missing || !fromPhone)) return say('offline');
      if (!off && starting() && (missing || gaveUp)) return goOn();
      if (!off && gaveUp) return fail();
      say(slow ? 'slow' : '');
    };
    setTimeout(function () {
      slow = true;
      if (stands() && trouble === '') say('slow');
    }, SLOW_MS);
    setTimeout(function () {
      gaveUp = true;
      if (stands()) fail();
    }, GIVE_UP_MS);
    window.addEventListener('online', network);
    window.addEventListener('offline', network);
    // The app's own script or stylesheet did not come, or it cannot run: without this the page stayed empty.
    window.addEventListener('error', function (event) {
      var from = event.target;
      // Only a file of the build, from our own address: one of the browser or of an extension stops nothing here.
      var file = event.filename || (from && (from.tagName === 'SCRIPT' ? from.src : from.rel === 'stylesheet' && from.href)) || '';
      if (!starting() || file.indexOf(new URL('/assets/', document.baseURI).href) !== 0) return;
      missing = true;
      fail();
    }, true);
    document.addEventListener('click', function (event) {
      // Not once a screen has come: the touch itself has just taken the cover away.
      if (stands() && /failed|again|slow/.test(trouble) && event.target && event.target.closest && event.target.closest('#update-cover button')) goRound();
    });
  }
})();
