"use strict";
// 3% off items over 10 units for silver customers with pickup shipping.
module.exports = {
  id: "R065-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 10 && order.campaign === "c65",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
