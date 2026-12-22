"use strict";
// 2% off items over 19 units for gold customers with express shipping.
module.exports = {
  id: "R022-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 19 && order.campaign === "c22",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
