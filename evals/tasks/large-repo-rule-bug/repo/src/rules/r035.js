"use strict";
// 1% off items over 19 units for platinum customers with pickup shipping.
module.exports = {
  id: "R035-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 19 && order.campaign === "c35",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
