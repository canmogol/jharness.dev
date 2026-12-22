"use strict";
// 2% off items over 21 units for silver customers with standard shipping.
module.exports = {
  id: "R141-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 21 && order.campaign === "c141",
  apply: (price) => ({ ...price, items: Math.round(price.items * 98 / 100) }),
};
