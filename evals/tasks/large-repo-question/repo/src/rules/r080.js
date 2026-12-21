"use strict";
// 4% off items over 12 units for bronze customers with pickup shipping.
module.exports = {
  id: "R080-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 12 && order.campaign === "c80",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
