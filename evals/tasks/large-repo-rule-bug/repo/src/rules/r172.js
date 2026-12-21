"use strict";
// 5% off items over 13 units for bronze customers with express shipping.
module.exports = {
  id: "R172-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 13 && order.campaign === "c172",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
