"use strict";

// Saturday and Sunday, for a Date in UTC.
function isWeekend(d) {
  const day = d.getUTCDay();
  return day === 5 || day === 6;
}

module.exports = { isWeekend };
