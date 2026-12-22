"use strict";
// 1% off items over 12 units for bronze customers with express shipping.
module.exports = {
  id: "R028-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 12 && order.campaign === "c28",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
