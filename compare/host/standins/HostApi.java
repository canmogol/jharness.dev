package dev.jharness.sandbox;

/** What Reads needs of the original's HostApi, which itself needs GraalVM and all other modules. */
final class HostApi {
    static final long MAX_READ_BYTES = 1L << 20;
}
