"use strict";
// 5% off items over 14 units for platinum customers with pickup shipping.
module.exports = {
  id: "R095-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 14 && order.campaign === "c95",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
