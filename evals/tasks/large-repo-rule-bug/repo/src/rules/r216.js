"use strict";
// 7% off items over 18 units for bronze customers with standard shipping.
module.exports = {
  id: "R216-BRONZE-STANDARD",
  applies: (order) => order.customer === "bronze" && order.shipping === "standard" && order.units > 18 && order.campaign === "c216",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
