"use strict";
// 4% off items over 20 units for bronze customers with standard shipping.
module.exports = {
  id: "R192-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 20 && order.campaign === "c192",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
