package com.rincoltech.bms.core.agency.internal;

import com.rincoltech.bms.kernel.PersonalDataEraser;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/** Agent banking's part of removing a closed business (ADR-090): the free notes of the money put in or taken out may name people. */
@Component
class AgencyErasure implements PersonalDataEraser {

    private final JdbcClient jdbc;

    AgencyErasure(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public String area() {
        return "agency";
    }

    @Override
    public int erase() {
        return jdbc.sql("UPDATE agency_movements SET note = NULL WHERE note IS NOT NULL")
                .update();
    }
}
