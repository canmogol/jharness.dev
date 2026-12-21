"use strict";
// 5% off items over 17 units for gold customers with express shipping.
module.exports = {
  id: "R046-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 17 && order.campaign === "c46",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
