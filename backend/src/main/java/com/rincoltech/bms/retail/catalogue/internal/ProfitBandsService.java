package com.rincoltech.bms.retail.catalogue.internal;

import com.rincoltech.bms.core.audit.AuditLog;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Versions;
import com.rincoltech.bms.retail.catalogue.internal.ProfitBandsApi.Band;
import com.rincoltech.bms.retail.catalogue.internal.ProfitBandsApi.BandSet;
import com.rincoltech.bms.retail.catalogue.internal.ProfitBandsApi.BandSetUpdate;
import com.rincoltech.bms.retail.catalogue.internal.ProfitBandsApi.Bands;
import com.rincoltech.bms.retail.catalogue.internal.ProfitBandsApi.BandsUpdate;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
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
 * new bands. Issue #1064: named sets beside the general bands, each attached to categories and price lists, saved under
 * the same version and audited in the same entry.
 */
@Service
class ProfitBandsService {

    /** The name the screen gives the general bands; no named set may take it (issue #1064). */
    static final String GENERAL = "General";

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
        validate(bands, null);
        List<BandSetUpdate> sets = u.sets();
        List<BandSet> setsBefore = setRows();
        if (sets != null) {
            validateSets(sets, setsBefore);
        }
        List<Band> before = bandRows(null);
        UUID by = CurrentPrincipal.require().userId();
        // Every DELETE also names the tenant: row-level security already scopes it, this is defence in depth.
        jdbc.sql(
                        "DELETE FROM retail_profit_bands WHERE band_set_id IS NULL AND tenant_id = current_setting('app.tenant_id')::uuid")
                .update();
        insertBands(null, bands);
        if (sets != null) {
            replaceSets(sets, setsBefore, by);
        }
        jdbc.sql("""
                        UPDATE retail_profit_band_settings
                           SET version = version + 1, updated_at = now(), updated_by = ?
                        """).param(by).update();
        Bands after = current();
        Map<String, Object> was = new LinkedHashMap<>();
        was.put("bands", before);
        was.put("sets", setsBefore);
        Map<String, Object> now = new LinkedHashMap<>();
        now.put("bands", after.bands());
        now.put("sets", after.sets());
        audit.record(new AuditLog.Entry(
                "retail.profit_bands.changed",
                "retail.profit_band_settings",
                tenant.profile().id(),
                null,
                was,
                now));
        return after;
    }

    /**
     * Issue #1064: the named sets replaced as a whole. A set left out is removed with its bands and attachments (the
     * foreign keys cascade); a kept set is renamed in two steps so two sets may swap names in one save under the
     * unique name index; every set's bands and attachments are written again.
     */
    private void replaceSets(List<BandSetUpdate> sets, List<BandSet> setsBefore, UUID by) {
        Set<UUID> kept = new HashSet<>();
        for (BandSetUpdate s : sets) {
            if (s.id() != null) {
                kept.add(s.id());
            }
        }
        for (BandSet old : setsBefore) {
            if (!kept.contains(old.id())) {
                jdbc.sql(
                                "DELETE FROM retail_profit_band_sets WHERE id = ? AND tenant_id = current_setting('app.tenant_id')::uuid")
                        .param(old.id())
                        .update();
            }
        }
        jdbc.sql(
                        "DELETE FROM retail_profit_bands WHERE band_set_id IS NOT NULL AND tenant_id = current_setting('app.tenant_id')::uuid")
                .update();
        jdbc.sql(
                        "DELETE FROM retail_profit_band_set_categories WHERE tenant_id = current_setting('app.tenant_id')::uuid")
                .update();
        jdbc.sql(
                        "DELETE FROM retail_profit_band_set_price_lists WHERE tenant_id = current_setting('app.tenant_id')::uuid")
                .update();
        for (UUID id : kept) {
            jdbc.sql("UPDATE retail_profit_band_sets SET name = id::text WHERE id = ?")
                    .param(id)
                    .update();
        }
        for (BandSetUpdate s : sets) {
            UUID id = s.id();
            if (id == null) {
                id = UUID.randomUUID();
                jdbc.sql("""
                                INSERT INTO retail_profit_band_sets (id, tenant_id, name, created_by)
                                VALUES (?, current_setting('app.tenant_id')::uuid, ?, ?)
                                """).params(id, s.name().strip(), by).update();
            } else {
                jdbc.sql("UPDATE retail_profit_band_sets SET name = ? WHERE id = ?")
                        .params(s.name().strip(), id)
                        .update();
            }
            insertBands(id, s.bands());
            for (UUID category : distinct(s.categoryIds())) {
                jdbc.sql("""
                                INSERT INTO retail_profit_band_set_categories (tenant_id, category_id, band_set_id)
                                VALUES (current_setting('app.tenant_id')::uuid, ?, ?)
                                """).params(category, id).update();
            }
            for (UUID list : distinct(s.priceListIds())) {
                jdbc.sql("""
                                INSERT INTO retail_profit_band_set_price_lists (tenant_id, price_list_id, band_set_id)
                                VALUES (current_setting('app.tenant_id')::uuid, ?, ?)
                                """).params(list, id).update();
            }
        }
    }

    private void insertBands(UUID setId, List<Band> bands) {
        for (Band b : bands) {
            jdbc.sql("""
                            INSERT INTO retail_profit_bands (tenant_id, band_set_id, from_cost_minor, min_profit_minor)
                            VALUES (current_setting('app.tenant_id')::uuid, ?, ?, ?)
                            """).params(setId, b.fromCostMinor(), b.minProfitMinor()).update();
        }
    }

    private Bands current() {
        return new Bands(bandRows(null), setRows(), version());
    }

    private List<Band> bandRows(UUID setId) {
        return jdbc.sql("""
                        SELECT from_cost_minor, min_profit_minor FROM retail_profit_bands
                         WHERE band_set_id IS NOT DISTINCT FROM ?::uuid
                         ORDER BY from_cost_minor
                        """)
                .param(setId)
                .query((rs, n) -> new Band(rs.getLong(1), rs.getLong(2)))
                .list();
    }

    private List<BandSet> setRows() {
        List<UUID[]> categories = jdbc.sql("SELECT band_set_id, category_id FROM retail_profit_band_set_categories")
                .query((rs, n) -> new UUID[] {rs.getObject(1, UUID.class), rs.getObject(2, UUID.class)})
                .list();
        List<UUID[]> lists = jdbc.sql("SELECT band_set_id, price_list_id FROM retail_profit_band_set_price_lists")
                .query((rs, n) -> new UUID[] {rs.getObject(1, UUID.class), rs.getObject(2, UUID.class)})
                .list();
        return jdbc
                .sql("SELECT id, name FROM retail_profit_band_sets ORDER BY lower(name)")
                .query((rs, n) -> {
                    UUID id = rs.getObject(1, UUID.class);
                    return new BandSet(id, rs.getString(2), null, attached(categories, id), attached(lists, id));
                })
                .list()
                .stream()
                .map(s -> new BandSet(s.id(), s.name(), bandRows(s.id()), s.categoryIds(), s.priceListIds()))
                .toList();
    }

    private static List<UUID> attached(List<UUID[]> pairs, UUID setId) {
        return pairs.stream()
                .filter(p -> p[0].equals(setId))
                .map(p -> p[1])
                .sorted()
                .toList();
    }

    private static List<UUID> distinct(List<UUID> ids) {
        return ids == null ? List.of() : List.copyOf(new LinkedHashSet<>(ids));
    }

    private int version() {
        return jdbc.sql("SELECT version FROM retail_profit_band_settings")
                .query(Integer.class)
                .optional()
                .orElse(1);
    }

    /**
     * Issue #1064: every set named once (and never "General", the name the screen gives the general bands), every
     * set's bands starting at 0 with no two at one cost, a category or a price list in at most one set, and every id
     * one this business holds.
     */
    private void validateSets(List<BandSetUpdate> sets, List<BandSet> setsBefore) {
        Set<String> names = new HashSet<>();
        Set<UUID> known = new HashSet<>();
        setsBefore.forEach(s -> known.add(s.id()));
        Set<UUID> ids = new HashSet<>();
        Set<UUID> categories = new HashSet<>();
        Set<UUID> lists = new HashSet<>();
        for (BandSetUpdate s : sets) {
            String name = s.name().strip();
            if (name.equalsIgnoreCase(GENERAL) || !names.add(name.toLowerCase(Locale.ROOT))) {
                throw ApiException.rule(
                        "profit_band_set_name_taken",
                        "Another set is already called " + name + ". Give each set its own name.");
            }
            if (s.id() != null && (!known.contains(s.id()) || !ids.add(s.id()))) {
                throw ApiException.rule(
                        "profit_band_set_unknown", "One of the sets no longer exists. Open the screen again.");
            }
            if (s.bands().isEmpty()) {
                throw ApiException.rule(
                        "profit_bands_gap",
                        "The " + name + " set has no bands. Add a band that starts at 0, or remove the set.");
            }
            validate(s.bands(), name);
            for (UUID c : distinct(s.categoryIds())) {
                if (!categories.add(c)) {
                    throw ApiException.rule(
                            "profit_band_set_category_twice",
                            "A category is in two sets. Each category can use only one set.");
                }
            }
            for (UUID l : distinct(s.priceListIds())) {
                if (!lists.add(l)) {
                    throw ApiException.rule(
                            "profit_band_set_price_list_twice",
                            "A price list is in two sets. Each price list can use only one set.");
                }
            }
        }
        if (!categories.isEmpty()
                && count("SELECT count(*) FROM retail_categories WHERE id IN (:ids)", categories)
                        != categories.size()) {
            throw ApiException.rule(
                    "unknown_category", "One of the categories no longer exists. Open the screen again.");
        }
        if (!lists.isEmpty()
                && count("SELECT count(*) FROM retail_price_lists WHERE id IN (:ids)", lists) != lists.size()) {
            throw ApiException.rule(
                    "unknown_price_list", "One of the price lists no longer exists. Open the screen again.");
        }
    }

    private long count(String sql, Set<UUID> ids) {
        return jdbc.sql(sql).param("ids", ids).query(Long.class).single();
    }

    /**
     * No gap before the first band and no two bands starting at the same cost; an empty general table is always valid.
     * {@code set} names a named set in the message, null for the general bands (whose words are unchanged).
     */
    private static void validate(List<Band> bands, String set) {
        if (bands.isEmpty()) {
            return;
        }
        Set<Long> starts = new HashSet<>();
        boolean fromZero = false;
        for (Band b : bands) {
            if (!starts.add(b.fromCostMinor())) {
                throw ApiException.rule(
                        "profit_bands_overlap",
                        (set == null ? "Two bands" : "In the " + set + " set, two bands")
                                + " start at the same cost. Each band must start at its own cost.");
            }
            fromZero |= b.fromCostMinor() == 0;
        }
        if (!fromZero) {
            throw ApiException.rule(
                    "profit_bands_gap",
                    (set == null ? "The bands" : "The " + set + " bands")
                            + " must cover every cost from 0 upward. Add a band that starts at 0.");
        }
    }
}
