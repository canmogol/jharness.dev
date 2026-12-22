"use strict";
// 3% off items over 22 units for gold customers with express shipping.
module.exports = {
  id: "R142-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 22 && order.campaign === "c142",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
