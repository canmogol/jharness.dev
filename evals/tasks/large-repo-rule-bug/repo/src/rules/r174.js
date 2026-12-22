"use strict";
// 7% off items over 15 units for gold customers with standard shipping.
module.exports = {
  id: "R174-GOLD-STANDARD",
  applies: (order) => order.customer === "gold" && order.shipping === "standard" && order.units > 15 && order.campaign === "c174",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
