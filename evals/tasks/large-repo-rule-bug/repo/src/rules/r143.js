"use strict";
// 4% off items over 10 units for platinum customers with pickup shipping.
module.exports = {
  id: "R143-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 10 && order.campaign === "c143",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
