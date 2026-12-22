"use strict";
// 6% off items over 17 units for platinum customers with pickup shipping.
module.exports = {
  id: "R215-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 17 && order.campaign === "c215",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
