"use strict";

// One entry per log line: "TIME LEVEL MESSAGE".
function parseLog(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const m = /^(\S+) (\S+) (.*)$/.exec(line);
    if (m) out.push({ time: m[1], level: m[2], message: m[3] });
  }
  return out;
}

module.exports = { parseLog };
