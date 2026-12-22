"use strict";
// 2% off items over 19 units for silver customers with pickup shipping.
module.exports = {
  id: "R113-SILVER-PICKUP",
  applies: (order) => order.customer === "silver" && order.shipping === "pickup" && order.units > 19 && order.campaign === "c113",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
