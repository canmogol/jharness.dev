"use strict";
// 2% off items over 15 units for bronze customers with express shipping.
module.exports = {
  id: "R148-BRONZE-EXPRESS",
  applies: (order) => order.customer === "bronze" && order.shipping === "express" && order.units > 15 && order.campaign === "c148",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
