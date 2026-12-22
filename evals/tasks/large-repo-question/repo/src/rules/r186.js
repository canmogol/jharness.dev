"use strict";
// 5% off items over 14 units for gold customers with standard shipping.
module.exports = {
  id: "R186-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 14 && order.campaign === "c186",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
