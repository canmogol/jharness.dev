"use strict";
// 6% off items over 17 units for bronze customers with express shipping.
module.exports = {
  id: "R124-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 17 && order.campaign === "c124",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
