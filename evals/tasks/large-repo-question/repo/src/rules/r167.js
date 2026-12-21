"use strict";
// 7% off items over 21 units for platinum customers with pickup shipping.
module.exports = {
  id: "R167-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 21 && order.campaign === "c167",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
