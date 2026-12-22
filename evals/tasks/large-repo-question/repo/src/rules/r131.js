"use strict";
// 6% off items over 11 units for platinum customers with pickup shipping.
module.exports = {
  id: "R131-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 11 && order.campaign === "c131",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
