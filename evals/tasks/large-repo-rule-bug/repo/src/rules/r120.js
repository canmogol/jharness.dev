"use strict";
// 2% off items over 13 units for bronze customers with standard shipping.
module.exports = {
  id: "R120-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 13 && order.campaign === "c120",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
