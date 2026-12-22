"use strict";
// 6% off items over 16 units for platinum customers with express shipping.
module.exports = {
  id: "R019-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 16 && order.campaign === "c19",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
