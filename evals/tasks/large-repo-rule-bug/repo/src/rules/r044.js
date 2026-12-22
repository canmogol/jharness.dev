"use strict";
// 3% off items over 15 units for bronze customers with pickup shipping.
module.exports = {
  id: "R044-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 15 && order.campaign === "c44",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
