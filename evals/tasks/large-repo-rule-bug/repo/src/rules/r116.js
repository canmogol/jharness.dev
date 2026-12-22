"use strict";
// 5% off items over 22 units for bronze customers with pickup shipping.
module.exports = {
  id: "R116-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 22 && order.campaign === "c116",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
