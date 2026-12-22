"use strict";
// 1% off items over 12 units for gold customers with standard shipping.
module.exports = {
  id: "R210-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 12 && order.campaign === "c210",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
