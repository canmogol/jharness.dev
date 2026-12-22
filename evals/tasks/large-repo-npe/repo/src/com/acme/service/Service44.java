package com.acme.service;

import com.acme.model.Item44;

/** Prices item 44. */
public final class Service44 {
    private Service44() {
    }

    public static long price(Item44 item, int qty) {
        return item.cents() * qty;
    }
}
