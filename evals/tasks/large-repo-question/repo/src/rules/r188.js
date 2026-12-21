"use strict";
// 7% off items over 16 units for bronze customers with pickup shipping.
module.exports = {
  id: "R188-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 16 && order.campaign === "c188",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
