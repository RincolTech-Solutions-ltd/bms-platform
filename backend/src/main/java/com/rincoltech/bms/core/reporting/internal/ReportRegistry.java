package com.rincoltech.bms.core.reporting.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition;
import com.rincoltech.bms.core.reporting.ReportPack;
import com.rincoltech.bms.core.tenancy.TenantModules;
import com.rincoltech.bms.kernel.Principal;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import org.springframework.stereotype.Component;

/**
 * The reports the verticals registered (chapter 5 section 5.4.3): a map from key to definition, built once at
 * start. The catalogue a user sees is what is both in a module their tenant has on and under a permission they
 * hold (FR-RPT-01); a run is accepted on the same two tests.
 */
@Component
class ReportRegistry {

    private final Map<String, ReportDefinition> byKey = new TreeMap<>();
    private final TenantModules modules;

    ReportRegistry(List<ReportDefinition> definitions, TenantModules modules) {
        Set<String> seen = new HashSet<>();
        for (ReportDefinition d : definitions) {
            if (!seen.add(d.key())) {
                throw new IllegalStateException("Two reports are registered as " + d.key());
            }
            // JUSTIFICATION-A3: a pack (issue #229) is checked where every definition is, with its parts resolved.
            boolean formatsOk = d instanceof ReportPack
                    ? d.formats().equals(Set.of(ReportPack.FORMAT))
                    : d instanceof com.rincoltech.bms.core.reporting.ScreenExport
                            ? d.formats().equals(com.rincoltech.bms.core.reporting.ScreenExport.FORMATS)
                            : d.formats().stream()
                                    .allMatch(f ->
                                            f.equals("json") || f.equals("csv") || f.equals("pdf") || f.equals("xlsx"));
            if (!formatsOk) {
                throw new IllegalStateException("Report " + d.key() + " offers a format this build cannot render.");
            }
            byKey.put(d.key(), d);
        }
        for (ReportDefinition d : definitions) {
            if (d instanceof ReportPack pack) {
                if (pack.parts().isEmpty()) {
                    throw new IllegalStateException("Pack " + d.key() + " has no reports.");
                }
                for (String key : pack.parts()) {
                    ReportDefinition part = byKey.get(key);
                    if (part == null
                            || part instanceof ReportPack
                            || !part.formats().contains("pdf")
                            || !part.formats().contains("xlsx")) {
                        throw new IllegalStateException("Pack " + d.key() + " names " + key
                                + ", which is not a report with a PDF and a workbook.");
                    }
                }
            }
        }
        this.modules = modules;
    }

    /** The keys of every screen's Export (ADR-196): runs of these are not the report centre's to list or act on. */
    Set<String> exportKeys() {
        Set<String> keys = new java.util.TreeSet<>();
        byKey.forEach((key, d) -> {
            if (d instanceof com.rincoltech.bms.core.reporting.ScreenExport) {
                keys.add(key);
            }
        });
        return keys;
    }

    /** Whether a run of this key is a screen's Export, which only {@code /exports} reads (ADR-196). */
    boolean isExport(String key) {
        return find(key)
                .filter(com.rincoltech.bms.core.reporting.ScreenExport.class::isInstance)
                .isPresent();
    }

    /** The reports of a pack, in print order (checked at start, so every key resolves). */
    List<ReportDefinition> parts(ReportPack pack) {
        return pack.parts().stream().map(byKey::get).toList();
    }

    /**
     * Whether the principal may run the report: its permission, and for a pack the permission of every part as well
     * (ADR-038 decision 4).
     */
    boolean permitted(Principal principal, ReportDefinition d) {
        if (!principal.hasPermission(d.permission())) {
            return false;
        }
        return !(d instanceof ReportPack pack)
                || parts(pack).stream().allMatch(p -> principal.hasPermission(p.permission()));
    }

    Optional<ReportDefinition> find(String key) {
        return Optional.ofNullable(byKey.get(key));
    }

    /** The report when it exists, its module is on for the bound tenant and the report offers itself there. */
    Optional<ReportDefinition> findInTenant(String key) {
        return find(key).filter(this::offered);
    }

    /** What the principal may run in the bound tenant, by key. */
    List<ReportDefinition> available(Principal principal) {
        return byKey.values().stream()
                .filter(d -> permitted(principal, d))
                .filter(this::offered)
                .toList();
    }

    /**
     * Made, run and fetched whatever the reports switch says: the business's own copy of its data (ADR-074) and a screen's
     * Export (ADR-196), whose figures the caller can already read on the screen.
     */
    static boolean switchFree(ReportDefinition d) {
        return d.everyBusiness() || d instanceof com.rincoltech.bms.core.reporting.ScreenExport;
    }

    /** Every business has the module {@code core}; a vertical's report needs its module on (issue #215). */
    private boolean offered(ReportDefinition d) {
        return d.everyBusiness()
                || ((d.module().equals("core") || modules.isEnabled(d.module())) && d.offeredInTenant());
    }
}
