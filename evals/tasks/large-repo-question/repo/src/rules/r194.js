"use strict";
// 6% off items over 22 units for gold customers with pickup shipping.
module.exports = {
  id: "R194-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 22 && order.campaign === "c194",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
