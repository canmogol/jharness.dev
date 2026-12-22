"use strict";
// 4% off items over 13 units for platinum customers with standard shipping.
module.exports = {
  id: "R003-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 13 && order.campaign === "c3",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
