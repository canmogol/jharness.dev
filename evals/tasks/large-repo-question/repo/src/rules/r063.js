"use strict";
// 1% off items over 21 units for platinum customers with standard shipping.
module.exports = {
  id: "R063-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 21 && order.campaign === "c63",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
