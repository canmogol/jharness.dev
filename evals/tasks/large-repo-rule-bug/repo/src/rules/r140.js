"use strict";
// 1% off items over 20 units for bronze customers with pickup shipping.
module.exports = {
  id: "R140-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 20 && order.campaign === "c140",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
