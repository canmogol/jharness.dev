"use strict";
// 6% off items over 20 units for platinum customers with standard shipping.
module.exports = {
  id: "R075-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 20 && order.campaign === "c75",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
