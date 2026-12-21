"use strict";
// 2% off items over 13 units for platinum customers with express shipping.
module.exports = {
  id: "R211-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 13 && order.campaign === "c211",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
