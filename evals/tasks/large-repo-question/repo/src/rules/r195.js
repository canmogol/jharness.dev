"use strict";
// 7% off items over 10 units for platinum customers with standard shipping.
module.exports = {
  id: "R195-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 10 && order.campaign === "c195",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
