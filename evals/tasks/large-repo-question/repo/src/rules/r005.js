"use strict";
// 6% off items over 15 units for silver customers with pickup shipping.
module.exports = {
  id: "R005-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 15 && order.campaign === "c5",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
