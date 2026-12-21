package com.rincoltech.bms.retail.evening.internal;

import com.rincoltech.bms.kernel.PersonalDataEraser;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * The evening report's part of removing a closed business (issue #571, ADR-090; issue #1144): the owner's WhatsApp numbers and
 * the stored days, which hold staff and buyer names, and the files asked for by reply (issue #1331), kept by a hash of the
 * number. None is a money record, so all go.
 */
@Component
class EveningErasure implements PersonalDataEraser {

    private final JdbcClient jdbc;

    EveningErasure(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public String area() {
        return "retail_evening";
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public int erase() {
        // RLS scopes these too; the filter keeps them to the bound business under a role that bypasses it.
        return jdbc.sql("DELETE FROM retail_evening_replies WHERE tenant_id = current_setting('app.tenant_id')::uuid")
                        .update()
                + jdbc.sql("DELETE FROM retail_evening_links WHERE tenant_id = current_setting('app.tenant_id')::uuid")
                        .update()
                + jdbc.sql(
                                "DELETE FROM retail_evening_reports WHERE tenant_id = current_setting('app.tenant_id')::uuid")
                        .update()
                + jdbc.sql(
                                "DELETE FROM retail_evening_settings WHERE tenant_id = current_setting('app.tenant_id')::uuid")
                        .update();
    }
}
