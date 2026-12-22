package com.acme.service;

import com.acme.model.Item07;

/** Prices item 7. */
public final class Service07 {
    private Service07() {
    }

    public static long price(Item07 item, int qty) {
        return item.cents() * qty;
    }
}
