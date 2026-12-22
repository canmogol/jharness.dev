"use strict";
// 4% off items over 19 units for platinum customers with standard shipping.
module.exports = {
  id: "R087-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 19 && order.campaign === "c87",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
