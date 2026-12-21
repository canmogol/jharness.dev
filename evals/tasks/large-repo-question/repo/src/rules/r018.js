"use strict";
// 5% off items over 15 units for gold customers with standard shipping.
module.exports = {
  id: "R018-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 15 && order.campaign === "c18",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
