"use strict";
// 1% off items over 15 units for gold customers with express shipping.
module.exports = {
  id: "R070-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 15 && order.campaign === "c70",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
