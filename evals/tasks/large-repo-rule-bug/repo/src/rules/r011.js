"use strict";
// 5% off items over 21 units for platinum customers with pickup shipping.
module.exports = {
  id: "R011-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 21 && order.campaign === "c11",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
