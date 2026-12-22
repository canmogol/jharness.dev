"use strict";
// 6% off items over 14 units for gold customers with express shipping.
module.exports = {
  id: "R082-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 14 && order.campaign === "c82",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
