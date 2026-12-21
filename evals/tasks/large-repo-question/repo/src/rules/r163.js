"use strict";
// 3% off items over 17 units for platinum customers with express shipping.
module.exports = {
  id: "R163-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 17 && order.campaign === "c163",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
