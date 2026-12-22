"use strict";

const EUR_TO_USD = 1.1;

// Euros to dollars.
function toUsd(eur) {
  return eur * EUR_TO_USD;
}

module.exports = { toUsd, EUR_TO_USD };
