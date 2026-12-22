"use strict";
// 6% off items over 13 units for bronze customers with pickup shipping.
module.exports = {
  id: "R068-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 13 && order.campaign === "c68",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
