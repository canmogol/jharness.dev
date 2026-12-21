// jharness.dev (spec 207, D-236; spec 219, D-254): the theme switch, the Copy buttons, the header's height for
// scrolling, and the demo video tabs (spec 208, D-238). The inline script in <head> applies a stored theme before the
// first paint.
(function () {
  "use strict";
  var root = document.documentElement;
  var KEY = "jharness-theme";
  var dark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function current() {
    var t = root.getAttribute("data-theme");
    if (t === "light" || t === "dark") {
      return t;
    }
    return dark && dark.matches ? "dark" : "light";
  }

  var toggle = document.getElementById("theme-toggle");
  if (toggle) {
    var label = function () {
      toggle.setAttribute("aria-label", current() === "dark" ? "Switch to light mode" : "Switch to dark mode");
    };
    toggle.addEventListener("click", function () {
      var next = current() === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try {
        localStorage.setItem(KEY, next);
      } catch (e) {
        // Storage off: the switch still works for this visit.
      }
      label();
    });
    if (dark && dark.addEventListener) {
      dark.addEventListener("change", label);
    }
    label();
    toggle.hidden = false;
  }

  // Copy buttons: the hero's copies the install command, each Install block's copies its commands without the comment
  // lines. Without the Clipboard API the buttons stay hidden and the commands stay selectable.
  var wire = function (button, text) {
    var timer = 0;
    button.addEventListener("click", function () {
      navigator.clipboard.writeText(text()).then(function () {
        button.textContent = "Copied";
        clearTimeout(timer);
        timer = setTimeout(function () {
          button.textContent = "Copy";
        }, 2000);
      }, function () {
        button.textContent = "Select and copy";
      });
    });
    button.hidden = false;
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    var copy = document.getElementById("copy");
    var cmd = document.getElementById("install-cmd");
    if (copy && cmd) {
      wire(copy, function () {
        return cmd.textContent.trim();
      });
    }
    Array.prototype.forEach.call(document.querySelectorAll("[data-copy]"), function (button) {
      var pre = button.parentNode.querySelector("pre");
      if (pre) {
        wire(button, function () {
          var c = pre.cloneNode(true);
          Array.prototype.forEach.call(c.querySelectorAll(".c"), function (n) {
            n.parentNode.removeChild(n);
          });
          return c.textContent.trim();
        });
      }
    });
  }

  // Menu links land below the sticky header, whose height changes when it wraps on a phone.
  var head = document.querySelector(".site-head");
  if (head) {
    var setHead = function () {
      root.style.setProperty("--head", head.offsetHeight + 8 + "px");
    };
    setHead();
    if (window.ResizeObserver) {
      new ResizeObserver(setHead).observe(head);
    } else {
      window.addEventListener("resize", setHead);
    }
  }

  // Demo tabs: TUI first; arrow keys, Home and End move between them; switching pauses the other video. Nothing plays
  // until the visitor clicks a video.
  var demo = document.getElementById("demo");
  if (demo && !demo.hidden) {
    var tabs = Array.prototype.slice.call(demo.querySelectorAll('[role="tab"]'));
    var select = function (tab, focus) {
      tabs.forEach(function (t) {
        var on = t === tab;
        var panel = document.getElementById(t.getAttribute("aria-controls"));
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.tabIndex = on ? 0 : -1;
        if (panel) {
          panel.hidden = !on;
          var v = panel.querySelector("video");
          if (v && !on) {
            v.pause();
          }
          // A hidden tab's poster loads only when the tab first opens.
          if (v && on && !v.getAttribute("poster") && v.getAttribute("data-poster")) {
            v.setAttribute("poster", v.getAttribute("data-poster"));
          }
        }
      });
      if (focus) {
        tab.focus();
      }
    };
    tabs.forEach(function (tab, i) {
      tab.addEventListener("click", function () {
        select(tab, false);
      });
      tab.addEventListener("keydown", function (e) {
        var j = -1;
        if (e.key === "ArrowRight") {
          j = (i + 1) % tabs.length;
        } else if (e.key === "ArrowLeft") {
          j = (i - 1 + tabs.length) % tabs.length;
        } else if (e.key === "Home") {
          j = 0;
        } else if (e.key === "End") {
          j = tabs.length - 1;
        }
        if (j >= 0) {
          e.preventDefault();
          select(tabs[j], true);
        }
      });
    });
  }
})();
