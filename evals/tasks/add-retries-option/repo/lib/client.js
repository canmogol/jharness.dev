"use strict";
const { loadConfig } = require("./config");

class Client {
  constructor(options) {
    this.config = loadConfig(options);
  }

  // Runs fn once and returns its result.
  call(fn) {
    return fn(this.config.timeoutMs);
  }
}

module.exports = { Client };
