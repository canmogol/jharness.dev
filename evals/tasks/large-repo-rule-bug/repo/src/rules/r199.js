"use strict";
// 4% off items over 14 units for platinum customers with express shipping.
module.exports = {
  id: "R199-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 14 && order.campaign === "c199",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
