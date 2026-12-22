"use strict";
// 2% off items over 20 units for platinum customers with express shipping.
module.exports = {
  id: "R127-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 20 && order.campaign === "c127",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
