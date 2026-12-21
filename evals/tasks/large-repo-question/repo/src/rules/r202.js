"use strict";
// 7% off items over 17 units for gold customers with express shipping.
module.exports = {
  id: "R202-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 17 && order.campaign === "c202",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
