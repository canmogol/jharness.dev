package com.acme.service;

import com.acme.model.Item16;

/** Prices item 16. */
public final class Service16 {
    private Service16() {
    }

    public static long price(Item16 item, int qty) {
        return item.cents() * qty;
    }
}
