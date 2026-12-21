"use strict";
// 2% off items over 12 units for gold customers with express shipping.
module.exports = {
  id: "R106-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 12 && order.campaign === "c106",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
