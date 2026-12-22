"use strict";
// 7% off items over 11 units for gold customers with express shipping.
module.exports = {
  id: "R118-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 11 && order.campaign === "c118",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
