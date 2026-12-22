"use strict";
// 5% off items over 11 units for bronze customers with standard shipping.
module.exports = {
  id: "R144-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 11 && order.campaign === "c144",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
