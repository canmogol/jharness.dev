"use strict";
// 2% off items over 11 units for bronze customers with pickup shipping.
module.exports = {
  id: "R092-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 11 && order.campaign === "c92",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
