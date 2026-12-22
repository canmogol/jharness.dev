"use strict";

class Inventory {
  constructor() {
    this.stock = new Map();
  }

  add(sku, n) {
    this.stock.set(sku, (this.stock.get(sku) || 0) + n);
  }

  remove(sku, n) {
    this.stock.set(sku, (this.stock.get(sku) || 0) - n);
  }

  count(sku) {
    return this.stock.get(sku) || 0;
  }
}

module.exports = { Inventory };
