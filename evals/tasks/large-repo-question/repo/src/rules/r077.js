"use strict";
// 1% off items over 22 units for silver customers with pickup shipping.
module.exports = {
  id: "R077-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 22 && order.campaign === "c77",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
