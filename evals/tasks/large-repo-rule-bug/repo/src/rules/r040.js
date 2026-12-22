"use strict";
// 6% off items over 11 units for bronze customers with express shipping.
module.exports = {
  id: "R040-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 11 && order.campaign === "c40",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
