"use strict";
// 3% off items over 11 units for platinum customers with express shipping.
module.exports = {
  id: "R079-PLATINUM-EXPRESS",
  applies: (order) => order.customer === "platinum" && order.shipping === "express" && order.units > 11 && order.campaign === "c79",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
