package com.rincoltech.bms.core.tenancy;

import java.time.ZoneId;
import java.util.UUID;

/** Profile of the bound tenant: its currency and timezone are defaults for new records. */
public interface CurrentTenant {

    Profile profile();

    /**
     * @param demo true for the fabricated demo business of issue #1106 (ADR-163), {@code tenants.is_demo}: restricted, quiet and
     *     reset every night
     */
    record Profile(UUID id, String slug, String name, String currency, ZoneId timezone, boolean demo) {

        public Profile(UUID id, String slug, String name, String currency, ZoneId timezone) {
            this(id, slug, name, currency, timezone, false);
        }
    }
}
