package com.acme.service;

import com.acme.model.Item24;

/** Prices item 24. */
public final class Service24 {
    private Service24() {
    }

    public static long price(Item24 item, int qty) {
        return item.cents() * qty;
    }
}
