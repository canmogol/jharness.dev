"use strict";
const { discounted } = require("./discount");

// Total in cents, after the cart's discount code.
function total(items, code) {
  const sum = items.reduce((a, i) => a + i.cents * i.qty, 0);
  return discounted(sum, code);
}

module.exports = { total };
