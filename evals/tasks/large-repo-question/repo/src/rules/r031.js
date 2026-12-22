"use strict";
// 4% off items over 15 units for platinum customers with express shipping.
module.exports = {
  id: "R031-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 15 && order.campaign === "c31",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
