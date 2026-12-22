"use strict";
// 2% off items over 13 units for silver customers with pickup shipping.
module.exports = {
  id: "R029-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 13 && order.campaign === "c29",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
