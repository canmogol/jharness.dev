package com.acme.service;

import com.acme.model.Item41;

/** Prices item 41. */
public final class Service41 {
    private Service41() {
    }

    public static long price(Item41 item, int qty) {
        return item.cents() * qty;
    }
}
