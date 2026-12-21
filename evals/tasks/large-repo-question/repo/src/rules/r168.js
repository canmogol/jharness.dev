"use strict";
// 1% off items over 22 units for bronze customers with standard shipping.
module.exports = {
  id: "R168-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 22 && order.campaign === "c168",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
