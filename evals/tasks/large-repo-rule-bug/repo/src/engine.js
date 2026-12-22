"use strict";
const rules = require("./rules");
const { fee } = require("./shipping");

// Applies every rule that matches, in order, to a price {items, shipping} in cents.
function applyRules(order, price) {
  return rules.filter((r) => r.applies(order)).reduce((p, r) => r.apply(p), price);
}

function price(order) {
  const items = order.lines.reduce((a, l) => a + l.cents * l.qty, 0);
  const units = order.lines.reduce((a, l) => a + l.qty, 0);
  return applyRules({ ...order, units }, { items, shipping: fee(order) });
}

module.exports = { price, applyRules };
