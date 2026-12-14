package com.rincoltech.bms.core.identity.internal;

import org.springframework.web.method.HandlerMethod;

/** Test access to the demo guard's upload rule (issue #1106), for the reflection check of DemoTenantIT. */
public final class DemoGuardProbe {

    private DemoGuardProbe() {}

    public static boolean uploads(HandlerMethod method) {
        return DemoGuard.uploads(method);
    }
}
