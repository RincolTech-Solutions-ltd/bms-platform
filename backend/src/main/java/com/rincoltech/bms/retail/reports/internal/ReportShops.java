package com.rincoltech.bms.retail.reports.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Prepared;
import com.rincoltech.bms.core.reporting.ShopColumns;
import com.rincoltech.bms.core.tenancy.Branches;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * The shops of a retail report's Export (issue #1243 slice 2, ADR-196): which shops the caller may read it for, their names for
 * the columns and the file name, frozen into the run at the request and read back in the job, which has no principal.
 */
@Component
class ReportShops {

    static final String BRANCHES = "branches";
    static final String SHOPS = "shops";
    static final String CLOSED = "closed";

    private final RetailBranchContext context;

    ReportShops(RetailBranchContext context) {
        this.context = context;
    }

    /**
     * The shops {@code permission} covers, head office first, cut to {@code asked} when some were asked for: the open ones and
     * the closed ones in scope, which a report over every branch still counts (review of #1302: a closed shop with figures
     * keeps its column, so the shop columns add up to the file's own Total).
     */
    Map<UUID, String> visible(String permission, List<UUID> asked) {
        Map<UUID, String> out = new LinkedHashMap<>();
        Set<UUID> closed = Set.copyOf(context.inactiveInScope(permission));
        for (Branches.Branch b : context.visible(permission, closed)) {
            if (asked == null || asked.isEmpty() || asked.contains(b.id())) {
                out.put(b.id(), b.name());
            }
        }
        return out;
    }

    /** The closed shops among {@code shops}, for {@link #freeze}. */
    List<UUID> closedOf(String permission, Map<UUID, String> shops) {
        Set<UUID> closed = Set.copyOf(context.inactiveInScope(permission));
        return shops.keySet().stream().filter(closed::contains).toList();
    }

    /** Freezes the branch filter (null for every branch) and the shops' names into a run's scope. */
    static void freeze(Map<String, Object> scope, List<UUID> filter, Map<UUID, String> shops, List<UUID> closed) {
        scope.put(CLOSED, closed.stream().map(UUID::toString).toList());
        freeze(scope, filter, shops);
    }

    static void freeze(Map<String, Object> scope, List<UUID> filter, Map<UUID, String> shops) {
        scope.put(
                BRANCHES,
                filter == null ? null : filter.stream().map(UUID::toString).toList());
        Map<String, Object> names = new LinkedHashMap<>();
        shops.forEach((id, name) -> names.put(id.toString(), name));
        scope.put(SHOPS, names);
    }

    @SuppressWarnings("unchecked")
    static List<UUID> branches(Prepared run) {
        Object b = run.scope().get(BRANCHES);
        return b == null
                ? null
                : ((List<Object>) b)
                        .stream().map(x -> UUID.fromString(String.valueOf(x))).toList();
    }

    @SuppressWarnings("unchecked")
    static Map<UUID, String> shops(Prepared run) {
        Map<UUID, String> out = new LinkedHashMap<>();
        Object s = run.scope().get(SHOPS);
        if (s != null) {
            ((Map<String, Object>) s).forEach((id, name) -> out.put(UUID.fromString(id), String.valueOf(name)));
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    static Set<UUID> closed(Prepared run) {
        Set<UUID> out = new java.util.HashSet<>();
        Object c = run.scope().get(CLOSED);
        if (c != null) {
            ((List<Object>) c).forEach(id -> out.add(UUID.fromString(String.valueOf(id))));
        }
        return out;
    }

    /** The shop columns of a run: every open shop, and a closed one only when it has figures in {@code withFigures}. */
    static List<ShopColumns.Shop> columns(Prepared run, Set<UUID> withFigures) {
        Set<UUID> closed = closed(run);
        return shops(run).entrySet().stream()
                .filter(e -> !closed.contains(e.getKey()) || withFigures.contains(e.getKey()))
                .map(e -> new ShopColumns.Shop(e.getKey(), e.getValue()))
                .toList();
    }

    /** The shops as the columns of a {@link ShopColumns} table. */
    static List<ShopColumns.Shop> columns(Map<UUID, String> shops) {
        return shops.entrySet().stream()
                .map(e -> new ShopColumns.Shop(e.getKey(), e.getValue()))
                .toList();
    }

    /**
     * Download time: the downloader still holds {@code permission} over every branch the file covers (every branch of the
     * business for a file made over every branch), else the file is theirs no longer.
     */
    static boolean stillCovers(String permission, List<UUID> frozen) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> now = principal.branchFilter(permission, frozen);
        return frozen == null ? now == null : now.containsAll(frozen);
    }

    /** True when {@code permission} still holds in every branch of {@code frozen}, or everywhere when it is null. */
    static boolean stillHeldEverywhere(String permission, List<UUID> frozen) {
        return AnalyticsSupport.heldEverywhere(CurrentPrincipal.require(), permission, frozen);
    }
}
