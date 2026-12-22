"use strict";
// 5% off items over 19 units for silver customers with standard shipping.
module.exports = {
  id: "R165-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 19 && order.campaign === "c165",
  apply: (price) => ({ ...price, items: Math.round(price.items * 95 / 100) }),
};
