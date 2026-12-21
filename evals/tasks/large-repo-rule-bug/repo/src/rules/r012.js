"use strict";
// 6% off items over 22 units for bronze customers with standard shipping.
module.exports = {
  id: "R012-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 22 && order.campaign === "c12",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
