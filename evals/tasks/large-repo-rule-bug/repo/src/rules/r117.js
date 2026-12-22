"use strict";
// 6% off items over 10 units for silver customers with standard shipping.
module.exports = {
  id: "R117-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 10 && order.campaign === "c117",
  apply: (price) => ({ ...price, items: Math.round(price.items * 94 / 100) }),
};
