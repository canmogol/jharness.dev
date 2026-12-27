package org.graalvm.polyglot;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/** What HostApi needs of GraalVM's polyglot library: the mark on its methods. */
public final class HostAccess {
    @Retention(RetentionPolicy.RUNTIME)
    @Target(ElementType.METHOD)
    public @interface Export {}
}
