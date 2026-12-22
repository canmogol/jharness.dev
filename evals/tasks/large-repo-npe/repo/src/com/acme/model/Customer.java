package com.acme.model;

/** A customer; walk-in customers have no address (null). */
public record Customer(String name, Address address) {
    public static Customer walkIn(String name) {
        return new Customer(name, null);
    }
}
