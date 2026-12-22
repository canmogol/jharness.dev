"use strict";
// 6% off items over 18 units for platinum customers with pickup shipping.
module.exports = {
  id: "R047-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 18 && order.campaign === "c47",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
