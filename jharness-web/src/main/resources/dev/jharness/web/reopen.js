// Spec 186 (D-222): the page an address without its token gets. The session page drops ?t= from the address bar once it
// loads and keeps the token in this tab's sessionStorage; a reload of that tab comes here, finds it, fetches the page
// with it and shows that in place. The address never gets the token back, so a reload adds no visit with the token to
// the browser's history: only the first visit, the link that was opened, is there. This file holds no token: the
// server sends it to anyone who may reach the viewer.
(function () {
  "use strict";
  const key = "jharness.t:" + location.pathname;
  const say = text => {
    document.getElementById("msg").textContent = text;
  };
  let t = null;
  try {
    t = sessionStorage.getItem(key);
  } catch (e) {
    t = null;
  }
  if (!t || !/^[A-Za-z0-9_-]{16,128}$/.test(t)) {
    say("This address has no token. Open the link JHarness printed (jharness view, or /view in the terminal), or reload the tab it opened.");
    return;
  }
  say("Opening the session…");
  // A fetch is no navigation: it leaves the address and the history alone, and sends no Referer (no-referrer).
  fetch(location.pathname + "?t=" + encodeURIComponent(t), { cache: "no-store", credentials: "same-origin", redirect: "error" })
    .then(r => (r.ok ? r.text() : Promise.reject(r.status)))
    .then(html => {
      // The page's scripts are its own files (CSP script-src 'self'), named with the token, and run as the page loads.
      document.open();
      document.write(html);
      document.close();
    })
    .catch(status => {
      if (status !== 403) {
        say("The viewer didn't answer. Reload to try again.");
        return;
      }
      // A token the viewer no longer takes (a new jharness view) is forgotten, so the next reload says to open the link.
      try {
        sessionStorage.removeItem(key);
      } catch (e) {
        // No storage: nothing to forget.
      }
      say("This tab's session link no longer opens the page. Open the link JHarness printed (jharness view, or /view in the terminal).");
    });
})();
