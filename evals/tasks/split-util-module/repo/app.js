"use strict";
const { slugify, formatPrice } = require("./lib/util");

function productLine(name, cents) {
  return slugify(name) + ": " + formatPrice(cents);
}

module.exports = { productLine };
