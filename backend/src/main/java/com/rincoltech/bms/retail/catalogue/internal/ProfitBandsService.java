package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Versions;
import com.rincoltech.bms.retail.catalogue.internal.ProfitBandsApi.Band;
import com.rincoltech.bms.retail.catalogue.internal.ProfitBandsApi.Bands;
import com.rincoltech.bms.retail.catalogue.internal.ProfitBandsApi.BandsUpdate;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The owner's minimum profit bands (issue #1022, ADR-020 decision 5 as amended): a per business table of cost bands
 * and the minimum profit each asks for, edited under {@code retail.price.edit}, the same permission as any other
 * price setting. A tenant that never saved a table reads it empty and version 1, which keeps today's rule (strictly
 * above cost, {@code bms_retail_profit_floor}). Saved under {@code If-Match} on the version, audited with the old and
 * new bands.
 */
@Service
class ProfitBandsService {

    private final JdbcClient jdbc;
    private final AuditLog audit;
    private final CurrentTenant tenant;

    ProfitBandsService(JdbcClient jdbc, AuditLog audit, CurrentTenant tenant) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.tenant = tenant;
    }

    @Transactional(readOnly = true)
    Bands get() {
        return current();
    }

    @Transactional
    Bands update(String ifMatch, BandsUpdate u) {
        int expected = Versions.fromIfMatch(ifMatch);
        // The row exists from the first save; creating it is the same lock-then-compare as an update.
        jdbc.sql("""
                        INSERT INTO retail_profit_band_settings (tenant_id)
                        VALUES (current_setting('app.tenant_id')::uuid)
                        ON CONFLICT DO NOTHING
                        """).update();
        int currentVersion = jdbc.sql("SELECT version FROM retail_profit_band_settings FOR UPDATE")
                .query(Integer.class)
                .single();
        if (currentVersion != expected) {
            throw Versions.conflict(currentVersion);
        }
        List<Band> bands = u.bands() == null ? List.of() : u.bands();
        validate(bands);
        List<Band> before = bandRows();
        jdbc.sql("DELETE FROM retail_profit_bands").update();
        for (Band b : bands) {
            jdbc.sql("""
                            INSERT INTO retail_profit_bands (tenant_id, from_cost_minor, min_profit_minor)
                            VALUES (current_setting('app.tenant_id')::uuid, ?, ?)
                            """)
                    .params(b.fromCostMinor(), b.minProfitMinor())
                    .update();
        }
        UUID by = CurrentPrincipal.require().userId();
        jdbc.sql("""
                        UPDATE retail_profit_band_settings
                           SET version = version + 1, updated_at = now(), updated_by = ?
                        """)
                .param(by)
                .update();
        Map<String, Object> was = new LinkedHashMap<>();
        was.put("bands", before);
        Map<String, Object> now = new LinkedHashMap<>();
        now.put("bands", bands);
        audit.record(new AuditLog.Entry(
                "retail.profit_bands.changed", "retail.profit_band_settings", tenant.profile().id(), null, was, now));
        return current();
    }

    private Bands current() {
        return new Bands(bandRows(), version());
    }

    private List<Band> bandRows() {
        return jdbc.sql("SELECT from_cost_minor, min_profit_minor FROM retail_profit_bands ORDER BY from_cost_minor")
                .query((rs, n) -> new Band(rs.getLong(1), rs.getLong(2)))
                .list();
    }

    private int version() {
        return jdbc.sql("SELECT version FROM retail_profit_band_settings")
                .query(Integer.class)
                .optional()
                .orElse(1);
    }

    /** No gap before the first band and no two bands starting at the same cost; an empty table is always valid. */
    private static void validate(List<Band> bands) {
        if (bands.isEmpty()) {
            return;
        }
        Set<Long> starts = new HashSet<>();
        boolean fromZero = false;
        for (Band b : bands) {
            if (!starts.add(b.fromCostMinor())) {
                throw ApiException.rule(
                        "profit_bands_overlap",
                        "Two bands start at the same cost. Each band must start at its own cost.");
            }
            fromZero |= b.fromCostMinor() == 0;
        }
        if (!fromZero) {
            throw ApiException.rule(
                    "profit_bands_gap",
                    "The bands must cover every cost from 0 upward. Add a band that starts at 0.");
        }
    }
}
