"use strict";
// 3% off items over 16 units for gold customers with express shipping.
module.exports = {
  id: "R058-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 16 && order.campaign === "c58",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
