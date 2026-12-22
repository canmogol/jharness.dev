"use strict";
// 3% off items over 20 units for platinum customers with pickup shipping.
module.exports = {
  id: "R023-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 20 && order.campaign === "c23",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
