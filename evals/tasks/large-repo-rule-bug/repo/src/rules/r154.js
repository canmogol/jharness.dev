"use strict";
// 1% off items over 21 units for gold customers with express shipping.
module.exports = {
  id: "R154-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 21 && order.campaign === "c154",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
