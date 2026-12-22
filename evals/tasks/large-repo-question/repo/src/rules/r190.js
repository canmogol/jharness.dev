"use strict";
// 2% off items over 18 units for gold customers with express shipping.
module.exports = {
  id: "R190-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 18 && order.campaign === "c190",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
