package com.acme.service;

import com.acme.model.Item36;

/** Prices item 36. */
public final class Service36 {
    private Service36() {
    }

    public static long price(Item36 item, int qty) {
        return item.cents() * qty;
    }
}
