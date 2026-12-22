"use strict";
// 5% off items over 12 units for platinum customers with express shipping.
module.exports = {
  id: "R067-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 12 && order.campaign === "c67",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
