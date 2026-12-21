package com.acme.service;

import com.acme.model.Item20;

/** Prices item 20. */
public final class Service20 {
    private Service20() {
    }

    public static long price(Item20 item, int qty) {
        return item.cents() * qty;
    }
}
