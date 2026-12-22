"use strict";
// 6% off items over 15 units for platinum customers with express shipping.
module.exports = {
  id: "R187-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 15 && order.campaign === "c187",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
