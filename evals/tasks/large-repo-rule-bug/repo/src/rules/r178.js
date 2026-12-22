"use strict";
// 4% off items over 19 units for gold customers with express shipping.
module.exports = {
  id: "R178-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 19 && order.campaign === "c178",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
