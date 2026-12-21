"use strict";
// 3% off items over 19 units for bronze customers with express shipping.
module.exports = {
  id: "R100-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 19 && order.campaign === "c100",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
