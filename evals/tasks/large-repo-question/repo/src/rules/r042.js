"use strict";
// 1% off items over 13 units for gold customers with standard shipping.
module.exports = {
  id: "R042-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 13 && order.campaign === "c42",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
