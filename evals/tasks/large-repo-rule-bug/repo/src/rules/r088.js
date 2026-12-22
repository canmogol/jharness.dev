"use strict";
// 5% off items over 20 units for bronze customers with express shipping.
module.exports = {
  id: "R088-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 20 && order.campaign === "c88",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
