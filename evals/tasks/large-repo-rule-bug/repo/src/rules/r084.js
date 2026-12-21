"use strict";
// 1% off items over 16 units for bronze customers with standard shipping.
module.exports = {
  id: "R084-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 16 && order.campaign === "c84",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
