"use strict";
// 3% off items over 21 units for bronze customers with pickup shipping.
module.exports = {
  id: "R128-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 21 && order.campaign === "c128",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
