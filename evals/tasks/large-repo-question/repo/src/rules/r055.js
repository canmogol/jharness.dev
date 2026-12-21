"use strict";
// 7% off items over 13 units for platinum customers with express shipping.
module.exports = {
  id: "R055-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 13 && order.campaign === "c55",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
