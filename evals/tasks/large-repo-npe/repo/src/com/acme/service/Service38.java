package com.acme.service;

import com.acme.model.Item38;

/** Prices item 38. */
public final class Service38 {
    private Service38() {
    }

    public static long price(Item38 item, int qty) {
        return item.cents() * qty;
    }
}
