"use strict";
// 2% off items over 22 units for bronze customers with express shipping.
module.exports = {
  id: "R064-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 22 && order.campaign === "c64",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
