"use strict";
// 1% off items over 15 units for silver customers with pickup shipping.
module.exports = {
  id: "R161-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 15 && order.campaign === "c161",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
