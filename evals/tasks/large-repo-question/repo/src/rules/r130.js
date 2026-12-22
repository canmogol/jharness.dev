"use strict";
// 5% off items over 10 units for gold customers with express shipping.
module.exports = {
  id: "R130-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 10 && order.campaign === "c130",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
