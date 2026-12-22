"use strict";

const CODES = { SPRING10: 10, VIP25: 25 };

// Applies a percentage code; unknown codes change nothing.
function discounted(cents, code) {
  const pct = CODES[code];
  if (!pct) return cents;
  return Math.round(cents - cents * pct);
}

module.exports = { discounted, CODES };
