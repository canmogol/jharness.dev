package com.acme.service;

import com.acme.model.Item55;

/** Prices item 55. */
public final class Service55 {
    private Service55() {
    }

    public static long price(Item55 item, int qty) {
        return item.cents() * qty;
    }
}
