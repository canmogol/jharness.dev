"use strict";
// 2% off items over 17 units for bronze customers with pickup shipping.
module.exports = {
  id: "R176-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 17 && order.campaign === "c176",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
