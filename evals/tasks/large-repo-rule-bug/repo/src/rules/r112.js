"use strict";
// 1% off items over 18 units for bronze customers with express shipping.
module.exports = {
  id: "R112-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 18 && order.campaign === "c112",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
