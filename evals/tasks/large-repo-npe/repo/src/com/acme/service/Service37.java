package com.acme.service;

import com.acme.model.Item37;

/** Prices item 37. */
public final class Service37 {
    private Service37() {
    }

    public static long price(Item37 item, int qty) {
        return item.cents() * qty;
    }
}
