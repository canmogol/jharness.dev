"use strict";
// 6% off items over 15 units for bronze customers with standard shipping.
module.exports = {
  id: "R096-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 15 && order.campaign === "c96",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
