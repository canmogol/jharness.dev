package com.acme.service;

import com.acme.model.Item02;

/** Prices item 2. */
public final class Service02 {
    private Service02() {
    }

    public static long price(Item02 item, int qty) {
        return item.cents() * qty;
    }
}
