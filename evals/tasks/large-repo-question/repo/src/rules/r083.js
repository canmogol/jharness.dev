"use strict";
// 7% off items over 15 units for platinum customers with pickup shipping.
module.exports = {
  id: "R083-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 15 && order.campaign === "c83",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
