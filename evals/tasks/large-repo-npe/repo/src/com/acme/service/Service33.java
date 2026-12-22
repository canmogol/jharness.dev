package com.acme.service;

import com.acme.model.Item33;

/** Prices item 33. */
public final class Service33 {
    private Service33() {
    }

    public static long price(Item33 item, int qty) {
        return item.cents() * qty;
    }
}
