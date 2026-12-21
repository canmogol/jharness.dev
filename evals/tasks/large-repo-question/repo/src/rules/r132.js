"use strict";
// 7% off items over 12 units for bronze customers with standard shipping.
module.exports = {
  id: "R132-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 12 && order.campaign === "c132",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
