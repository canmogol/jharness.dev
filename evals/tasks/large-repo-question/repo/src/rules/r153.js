"use strict";
// 7% off items over 20 units for silver customers with standard shipping.
module.exports = {
  id: "R153-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 20 && order.campaign === "c153",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
