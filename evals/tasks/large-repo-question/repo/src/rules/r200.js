"use strict";
// 5% off items over 15 units for bronze customers with pickup shipping.
module.exports = {
  id: "R200-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 15 && order.campaign === "c200",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
