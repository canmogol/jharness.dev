"use strict";
// 4% off items over 18 units for bronze customers with pickup shipping.
module.exports = {
  id: "R164-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 18 && order.campaign === "c164",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
