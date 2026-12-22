"use strict";
// 6% off items over 12 units for gold customers with standard shipping.
module.exports = {
  id: "R054-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 12 && order.campaign === "c54",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
