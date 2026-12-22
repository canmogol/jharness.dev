"use strict";
// 1% off items over 14 units for bronze customers with pickup shipping.
module.exports = {
  id: "R056-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 14 && order.campaign === "c56",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
