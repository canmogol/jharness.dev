"use strict";
// 7% off items over 22 units for gold customers with standard shipping.
module.exports = {
  id: "R090-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 22 && order.campaign === "c90",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
