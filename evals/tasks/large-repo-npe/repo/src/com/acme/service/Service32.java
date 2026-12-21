package com.acme.service;

import com.acme.model.Item32;

/** Prices item 32. */
public final class Service32 {
    private Service32() {
    }

    public static long price(Item32 item, int qty) {
        return item.cents() * qty;
    }
}
