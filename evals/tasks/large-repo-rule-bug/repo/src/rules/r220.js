"use strict";
// 4% off items over 22 units for bronze customers with express shipping.
module.exports = {
  id: "R220-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 22 && order.campaign === "c220",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
