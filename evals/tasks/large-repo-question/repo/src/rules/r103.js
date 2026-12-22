"use strict";
// 6% off items over 22 units for platinum customers with express shipping.
module.exports = {
  id: "R103-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 22 && order.campaign === "c103",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
