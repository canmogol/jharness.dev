"use strict";
// 5% off items over 18 units for bronze customers with standard shipping.
module.exports = {
  id: "R060-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 18 && order.campaign === "c60",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
