"use strict";

// Parses the command line into config overrides.
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--timeout") out.timeoutMs = Number(argv[++i]);
    else throw new Error("unknown option " + argv[i]);
  }
  return out;
}

module.exports = { parseArgs };
