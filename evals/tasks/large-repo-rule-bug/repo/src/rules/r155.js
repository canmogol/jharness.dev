"use strict";
// 2% off items over 22 units for platinum customers with pickup shipping.
module.exports = {
  id: "R155-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 22 && order.campaign === "c155",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
