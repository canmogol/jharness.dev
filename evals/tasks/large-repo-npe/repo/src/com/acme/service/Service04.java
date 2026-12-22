package com.acme.service;

import com.acme.model.Item04;

/** Prices item 4. */
public final class Service04 {
    private Service04() {
    }

    public static long price(Item04 item, int qty) {
        return item.cents() * qty;
    }
}
