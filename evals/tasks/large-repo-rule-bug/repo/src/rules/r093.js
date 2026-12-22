"use strict";
// 3% off items over 12 units for silver customers with standard shipping.
module.exports = {
  id: "R093-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 12 && order.campaign === "c93",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
