"use strict";
// 3% off items over 12 units for bronze customers with express shipping.
module.exports = {
  id: "R184-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 12 && order.campaign === "c184",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
