"use strict";
// 2% off items over 18 units for bronze customers with pickup shipping.
module.exports = {
  id: "R008-BRONZE-PICKUP",
  applies: (order) => order.customer === "bronze" && order.shipping === "pickup" && order.units > 18 && order.campaign === "c8",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
