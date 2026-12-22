package com.acme.service;

import com.acme.model.Item13;

/** Prices item 13. */
public final class Service13 {
    private Service13() {
    }

    public static long price(Item13 item, int qty) {
        return item.cents() * qty;
    }
}
