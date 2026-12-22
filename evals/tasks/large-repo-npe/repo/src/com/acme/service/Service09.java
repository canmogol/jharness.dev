package com.acme.service;

import com.acme.model.Item09;

/** Prices item 9. */
public final class Service09 {
    private Service09() {
    }

    public static long price(Item09 item, int qty) {
        return item.cents() * qty;
    }
}
