"use strict";
// 6% off items over 16 units for gold customers with pickup shipping.
module.exports = {
  id: "R110-GOLD-PICKUP",
  applies: (order) => order.customer === "gold" && order.shipping === "pickup" && order.units > 16 && order.campaign === "c110",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
