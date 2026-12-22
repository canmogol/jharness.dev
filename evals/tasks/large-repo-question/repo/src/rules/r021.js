"use strict";
// 1% off items over 18 units for silver customers with standard shipping.
module.exports = {
  id: "R021-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 18 && order.campaign === "c21",
  apply: (price) => ({ ...price, items: Math.round(price.items * 99 / 100) }),
};
