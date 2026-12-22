"use strict";
// 7% off items over 18 units for gold customers with express shipping.
module.exports = {
  id: "R034-GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express" && order.units > 18 && order.campaign === "c34",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
