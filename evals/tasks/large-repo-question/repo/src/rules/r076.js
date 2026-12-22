"use strict";
// 7% off items over 21 units for bronze customers with express shipping.
module.exports = {
  id: "R076-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 21 && order.campaign === "c76",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
