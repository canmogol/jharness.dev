"use strict";
// 7% off items over 14 units for bronze customers with express shipping.
module.exports = {
  id: "R160-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 14 && order.campaign === "c160",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
