"use strict";
// 3% off items over 10 units for bronze customers with standard shipping.
module.exports = {
  id: "R156-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 10 && order.campaign === "c156",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
