"use strict";
// 3% off items over 18 units for silver customers with standard shipping.
module.exports = {
  id: "R177-SILVER-STANDARD",
  applies: (order) => order.customer === "silver" && order.shipping === "standard" && order.units > 18 && order.campaign === "c177",
  apply: (price) => ({ ...price, items: Math.round(price.items * 97 / 100) }),
};
