"use strict";
// 7% off items over 17 units for bronze customers with pickup shipping.
module.exports = {
  id: "R020-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 17 && order.campaign === "c20",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
