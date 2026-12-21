"use strict";
// 3% off items over 13 units for bronze customers with express shipping.
module.exports = {
  id: "R016-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 13 && order.campaign === "c16",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
