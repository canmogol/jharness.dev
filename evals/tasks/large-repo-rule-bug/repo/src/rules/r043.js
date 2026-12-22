"use strict";
// 2% off items over 14 units for platinum customers with express shipping.
module.exports = {
  id: "R043-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 14 && order.campaign === "c43",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
