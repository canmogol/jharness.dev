"use strict";
// 4% off items over 17 units for platinum customers with pickup shipping.
module.exports = {
  id: "R059-PLATINUM-PICKUP",
  applies: (order) => order.customer === "platinum" && order.shipping === "pickup" && order.units > 17 && order.campaign === "c59",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
