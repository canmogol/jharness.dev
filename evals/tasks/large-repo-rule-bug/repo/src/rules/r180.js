"use strict";
// 6% off items over 21 units for bronze customers with standard shipping.
module.exports = {
  id: "R180-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 21 && order.campaign === "c180",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
