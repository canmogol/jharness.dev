"use strict";

const DEFAULTS = { timeoutMs: 5000 };

function loadConfig(overrides) {
  return Object.assign({}, DEFAULTS, overrides || {});
}

module.exports = { loadConfig, DEFAULTS };
