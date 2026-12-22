package com.acme.service;

import com.acme.model.Item50;

/** Prices item 50. */
public final class Service50 {
    private Service50() {
    }

    public static long price(Item50 item, int qty) {
        return item.cents() * qty;
    }
}
