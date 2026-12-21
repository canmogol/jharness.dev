"use strict";
// 3% off items over 17 units for bronze customers with standard shipping.
module.exports = {
  id: "R072-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 17 && order.campaign === "c72",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
