"use strict";
// 5% off items over 11 units for silver customers with pickup shipping.
module.exports = {
  id: "R053-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 11 && order.campaign === "c53",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
