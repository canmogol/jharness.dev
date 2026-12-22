"use strict";
// 5% off items over 18 units for platinum customers with express shipping.
module.exports = {
  id: "R151-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 18 && order.campaign === "c151",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
