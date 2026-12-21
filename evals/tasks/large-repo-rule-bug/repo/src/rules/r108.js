"use strict";
// 4% off items over 14 units for bronze customers with standard shipping.
module.exports = {
  id: "R108-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 14 && order.campaign === "c108",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
