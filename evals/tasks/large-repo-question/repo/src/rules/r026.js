"use strict";
// 6% off items over 10 units for gold customers with pickup shipping.
module.exports = {
  id: "R026-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 10 && order.campaign === "c26",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
