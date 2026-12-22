"use strict";
// 7% off items over 19 units for bronze customers with standard shipping.
module.exports = {
  id: "R048-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 19 && order.campaign === "c48",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
