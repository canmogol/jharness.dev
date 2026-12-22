"use strict";
// 5% off items over 16 units for gold customers with express shipping.
module.exports = {
  id: "R214-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 16 && order.campaign === "c214",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
