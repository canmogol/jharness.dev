"use strict";
const util = require("./lib/util.js");

function heading(title) {
  return util.titleCase(title);
}

function total(prices) {
  return util.formatPrice(prices.map(util.parsePrice).reduce((a, b) => a + b, 0));
}

module.exports = { heading, total };
