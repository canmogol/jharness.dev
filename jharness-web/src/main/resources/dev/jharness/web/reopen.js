// Spec 186 (D-222): the page an address without its token gets. The session page drops ?t= from the address bar once it
// loads and keeps the token in this tab's sessionStorage; a reload of that tab comes here, finds it and opens the page
// with it again. This file holds no token: the server sends it to anyone who may reach the viewer.
(function () {
  "use strict";
  const key = "jharness.t:" + location.pathname;
  let t = null;
  try {
    t = sessionStorage.getItem(key);
  } catch (e) {
    t = null;
  }
  if (t && /^[A-Za-z0-9_-]{16,128}$/.test(t)) {
    location.replace(location.pathname + "?t=" + encodeURIComponent(t) + location.hash);
    return;
  }
  document.getElementById("msg").textContent =
    "This address has no token. Open the link JHarness printed (jharness view, or /view in the terminal), or reload the tab it opened.";
})();
