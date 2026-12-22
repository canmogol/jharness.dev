"use strict";
// 4% off items over 20 units for silver customers with pickup shipping.
module.exports = {
  id: "R101-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 20 && order.campaign === "c101",
  apply: (price) => ({ ...price, items: Math.round(price.items * 96 / 100) }),
};
