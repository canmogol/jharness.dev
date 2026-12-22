"use strict";
// 5% off items over 16 units for bronze customers with pickup shipping.
module.exports = {
  id: "R032-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 16 && order.campaign === "c32",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
