"use strict";
// 5% off items over 14 units for bronze customers with express shipping.
module.exports = {
  id: "R004-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 14 && order.campaign === "c4",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
