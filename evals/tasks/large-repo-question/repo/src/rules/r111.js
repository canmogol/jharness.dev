"use strict";
// 7% off items over 17 units for platinum customers with standard shipping.
module.exports = {
  id: "R111-PLATINUM-STANDARD",
  applies: (order) => order.customer === "platinum" && order.shipping === "standard" && order.units > 17 && order.campaign === "c111",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
