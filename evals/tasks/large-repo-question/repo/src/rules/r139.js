"use strict";
// 7% off items over 19 units for platinum customers with express shipping.
module.exports = {
  id: "R139-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 19 && order.campaign === "c139",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
