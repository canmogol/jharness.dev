package com.acme.service;

import com.acme.model.Item53;

/** Prices item 53. */
public final class Service53 {
    private Service53() {
    }

    public static long price(Item53 item, int qty) {
        return item.cents() * qty;
    }
}
