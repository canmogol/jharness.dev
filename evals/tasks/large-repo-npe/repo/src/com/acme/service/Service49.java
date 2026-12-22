package com.acme.service;

import com.acme.model.Item49;

/** Prices item 49. */
public final class Service49 {
    private Service49() {
    }

    public static long price(Item49 item, int qty) {
        return item.cents() * qty;
    }
}
