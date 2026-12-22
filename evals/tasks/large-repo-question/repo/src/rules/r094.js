"use strict";
// 4% off items over 13 units for gold customers with express shipping.
module.exports = {
  id: "R094-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 13 && order.campaign === "c94",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
