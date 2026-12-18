package com.rincoltech.bms.lending.watch.internal;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * What one run of the checks looks at: the business date, the branches (null for every branch, empty for none), the
 * business's currency and time zone. It carries no tenant: the tenant is the bound one, and every query also names it.
 */
record WatchScope(LocalDate today, List<UUID> branchIds, String currency, ZoneId zone) {

    WatchScope {
        branchIds = branchIds == null ? null : List.copyOf(branchIds);
    }

    /** True when the caller's branches leave nothing to look at. */
    boolean empty() {
        return branchIds != null && branchIds.isEmpty();
    }

    /** True for every branch of the business. */
    boolean allBranches() {
        return branchIds == null;
    }

    /**
     * The tenant and branch predicates on a {@code lending_loans} alias, as {@code " AND ..."}; the parameters go into
     * {@code p}. The tenant is named although row-level security already holds it, so no read depends on one guard alone.
     */
    String loans(String alias, Map<String, Object> p) {
        StringBuilder sql =
                new StringBuilder(" AND ").append(alias).append(".tenant_id = current_setting('app.tenant_id')::uuid");
        if (branchIds != null) {
            sql.append(" AND ").append(alias).append(".branch_id IN (:branches)");
            p.put("branches", branchIds);
        }
        return sql.toString();
    }
}
