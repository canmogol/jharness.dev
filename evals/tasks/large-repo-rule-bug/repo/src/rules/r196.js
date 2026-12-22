"use strict";
// 1% off items over 11 units for bronze customers with express shipping.
module.exports = {
  id: "R196-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 11 && order.campaign === "c196",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
