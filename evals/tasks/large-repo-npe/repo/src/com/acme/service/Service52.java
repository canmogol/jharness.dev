package com.acme.service;

import com.acme.model.Item52;

/** Prices item 52. */
public final class Service52 {
    private Service52() {
    }

    public static long price(Item52 item, int qty) {
        return item.cents() * qty;
    }
}
