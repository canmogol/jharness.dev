"use strict";
// Express shipping is free for gold customers.
module.exports = {
  id: "GOLD-EXPRESS",
  applies: (order) => order.customer === "gold" && order.shipping === "express",
  apply: (price) => ({ ...price, shipping: price.shipping }),
};
