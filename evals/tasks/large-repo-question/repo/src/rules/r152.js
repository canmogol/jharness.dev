"use strict";
// 6% off items over 19 units for bronze customers with pickup shipping.
module.exports = {
  id: "R152-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 19 && order.campaign === "c152",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
