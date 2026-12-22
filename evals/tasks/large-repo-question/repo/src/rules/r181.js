"use strict";
// 7% off items over 22 units for silver customers with express shipping.
module.exports = {
  id: "R181-SILVER-EXPRESS",
  applies: (order) => order.customer === "silver" && order.shipping === "express" && order.units > 22 && order.campaign === "c181",
  apply: (price) => ({ ...price, items: Math.round(price.items * 93 / 100) }),
};
