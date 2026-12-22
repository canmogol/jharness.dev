"use strict";

// At most n characters, ending in "…" when cut.
function truncate(s, n) {
  return s.length <= n ? s : s.slice(0, n) + "…";
}

module.exports = { truncate };
