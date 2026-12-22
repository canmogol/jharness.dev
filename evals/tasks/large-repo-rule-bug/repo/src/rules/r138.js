"use strict";
// 6% off items over 18 units for gold customers with standard shipping.
module.exports = {
  id: "R138-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 18 && order.campaign === "c138",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
