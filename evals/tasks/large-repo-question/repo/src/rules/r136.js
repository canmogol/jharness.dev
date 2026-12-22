"use strict";
// 4% off items over 16 units for bronze customers with express shipping.
module.exports = {
  id: "R136-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 16 && order.campaign === "c136",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
