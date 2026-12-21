"use strict";
// 4% off items over 21 units for platinum customers with express shipping.
module.exports = {
  id: "R115-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 21 && order.campaign === "c115",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
