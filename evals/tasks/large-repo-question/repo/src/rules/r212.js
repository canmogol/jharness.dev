"use strict";
// 3% off items over 14 units for bronze customers with pickup shipping.
module.exports = {
  id: "R212-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 14 && order.campaign === "c212",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
