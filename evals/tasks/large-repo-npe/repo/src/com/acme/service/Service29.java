package com.acme.service;

import com.acme.model.Item29;

/** Prices item 29. */
public final class Service29 {
    private Service29() {
    }

    public static long price(Item29 item, int qty) {
        return item.cents() * qty;
    }
}
