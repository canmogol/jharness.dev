"use strict";
// 4% off items over 21 units for bronze customers with standard shipping.
module.exports = {
  id: "R024-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 21 && order.campaign === "c24",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
