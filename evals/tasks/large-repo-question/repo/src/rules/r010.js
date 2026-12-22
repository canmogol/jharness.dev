"use strict";
// 4% off items over 20 units for gold customers with express shipping.
module.exports = {
  id: "R010-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 20 && order.campaign === "c10",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
