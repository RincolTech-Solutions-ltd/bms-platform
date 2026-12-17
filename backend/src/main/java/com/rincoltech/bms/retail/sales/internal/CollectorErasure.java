package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.kernel.PersonalDataEraser;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * The credit collector's part of removing a closed business (issue #571, ADR-090; issue #1151, ADR-179): what each buyer said
 * about reminders, which holds a hash of their number, goes. The reminders sent and the promises keep only amounts and dates
 * against the buyer's record, which the shop's own erasure turns into a numbered placeholder, so they stay.
 */
@Component
class CollectorErasure implements PersonalDataEraser {

    private final JdbcClient jdbc;

    CollectorErasure(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public String area() {
        return "retail_reminders";
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public int erase() {
        // RLS scopes it too; the filter keeps it to the bound business under a role that bypasses it.
        return jdbc.sql("DELETE FROM retail_reminder_consents WHERE tenant_id = current_setting('app.tenant_id')::uuid")
                .update();
    }
}
