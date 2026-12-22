"use strict";
// 1% off items over 18 units for platinum customers with pickup shipping.
module.exports = {
  id: "R203-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 18 && order.campaign === "c203",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
