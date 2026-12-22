"use strict";
// 6% off items over 10 units for bronze customers with express shipping.
module.exports = {
  id: "R208-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 10 && order.campaign === "c208",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
