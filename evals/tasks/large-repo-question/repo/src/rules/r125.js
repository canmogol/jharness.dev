"use strict";
// 7% off items over 18 units for silver customers with pickup shipping.
module.exports = {
  id: "R125-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 18 && order.campaign === "c125",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
