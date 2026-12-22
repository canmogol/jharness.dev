"use strict";
// 1% off items over 12 units for platinum customers with pickup shipping.
module.exports = {
  id: "R119-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 12 && order.campaign === "c119",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
