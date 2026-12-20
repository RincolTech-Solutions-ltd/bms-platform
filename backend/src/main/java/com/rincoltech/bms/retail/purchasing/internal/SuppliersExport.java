package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ReportParams;
import com.rincoltech.bms.core.reporting.ScreenExport;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Principal;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.Supplier;
import com.rincoltech.bms.retail.purchasing.internal.PurchasingApi.SupplierDetails;
import com.rincoltech.bms.retail.purchasing.internal.SuppliersRepository.Scope;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Export on Suppliers (issue #1317, slice 3e-2 of #1243, ADR-196): every supplier, or those the search on screen finds, with
 * the details the screen shows and the last delivery at the caller's shops. Suppliers are the business's, not a shop's, so
 * there are no shop columns; the shops and whose deliveries the caller reads (ADR-055) only set the last delivery date. The
 * bank account is in the file only when the caller may edit suppliers, as on screen (ADR-125); that is frozen at the request
 * and checked again at download.
 */
@Component
class SuppliersExport implements ScreenExport {

    static final String KEY = "retail.export.suppliers";
    static final String WITH_BANK = "with_bank";

    private final SuppliersRepository repo;
    private final RetailBranchContext branches;
    private final CurrentTenant tenant;
    private final BusinessClock clock;
    private final int matchesHeld;

    SuppliersExport(
            SuppliersRepository repo,
            RetailBranchContext branches,
            CurrentTenant tenant,
            BusinessClock clock,
            @Value(ScreenExports.SEARCH_MATCHES_SETTING) int matchesHeld) {
        this.repo = repo;
        this.branches = branches;
        this.tenant = tenant;
        this.clock = clock;
        this.matchesHeld = matchesHeld;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Suppliers";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/catalogue/suppliers";
    }

    @Override
    public String module() {
        return "retail";
    }

    @Override
    public String permission() {
        return PurchaseExports.PERMISSION;
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                List.of(), false, List.of(new Param(PurchaseExports.SEARCH, "text", false, "The search on screen.")));
    }

    @Override
    public Prepared prepare(Map<String, Object> params) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = ReportParams.uuids(params, ScreenExports.BRANCHES);
        String q = PurchaseExports.search(params);
        LocalDate today = clock.today(tenant.profile().timezone());
        Map<String, Object> normal = new LinkedHashMap<>();
        Map<String, Object> scope = new LinkedHashMap<>();
        List<UUID> filter = PurchaseExports.freeze(principal, branches, asked, normal, scope, null, null, today);
        scope.put(WITH_BANK, principal.hasPermission(SuppliersService.EDIT));
        PurchaseExports.putSearch(normal, q);
        if (q != null) {
            List<Supplier> found =
                    repo.suppliers(Search.parse(q), new Scope(filter, PurchasingService.ownRecordsOnly()));
            if (found.size() > matchesHeld) {
                throw PurchaseExports.tooWide("suppliers");
            }
            scope.put(
                    PurchaseExports.MATCHES,
                    found.stream().map(s -> s.id().toString()).toList());
        }
        return new Prepared(normal, scope, today);
    }

    @Override
    public String describeScope(Prepared run) {
        return String.valueOf(run.params().get(ScreenExports.SHOP));
    }

    @Override
    public Map<String, Object> dedupeScope(Prepared run) {
        Map<String, Object> out = PurchaseExports.dedupe(run);
        out.put(WITH_BANK, run.scope().get(WITH_BANK));
        return out;
    }

    /** As the purchasing lists, and a file with bank accounts only while the downloader may still edit suppliers. */
    @Override
    public boolean stillAllowed(Prepared run) {
        Principal principal = CurrentPrincipal.require();
        return PurchaseExports.stillAllowed(principal, run)
                && (!withBank(run) || principal.hasPermission(SuppliersService.EDIT));
    }

    @Override
    public void query(Prepared run, ReportOutput out) {
        out.checkpoint();
        boolean bank = withBank(run);
        List<UUID> matches = PurchaseExports.uuids(run, PurchaseExports.MATCHES);
        Set<UUID> wanted = matches == null ? null : new HashSet<>(matches);
        List<Supplier> all = repo.suppliers(
                null, new Scope(PurchaseExports.uuids(run, PurchaseExports.BRANCHES), PurchaseExports.own(run)));

        List<Column> columns = new ArrayList<>(List.of(
                new Column("supplier", "Supplier", Kind.TEXT),
                new Column("type", "Type", Kind.TEXT),
                new Column("phone", "Phone", Kind.TEXT),
                new Column("email", "Email", Kind.TEXT),
                new Column("address", "Address", Kind.TEXT),
                new Column("country", "Country", Kind.TEXT),
                new Column("website", "Website", Kind.TEXT),
                new Column("payment_terms", "Payment terms", Kind.TEXT)));
        if (bank) {
            columns.add(new Column("bank_account", "Bank account", Kind.TEXT));
        }
        columns.add(new Column("notes", "Notes", Kind.TEXT));
        columns.add(new Column("last_delivery_on", "Last delivery", Kind.DATE));
        columns.add(new Column("status", "Status", Kind.TEXT));
        ReportOutput.Table table = out.table("suppliers", "Suppliers", columns);
        long count = 0;
        for (Supplier s : all) {
            if (wanted != null && !wanted.contains(s.id())) {
                continue;
            }
            SupplierDetails d = s.details() == null ? SupplierDetails.NONE : s.details();
            List<Object> cells = new ArrayList<>(List.of(
                    PurchaseExports.nonNull(s.name()),
                    PurchaseExports.nonNull(d.supplierType()),
                    PurchaseExports.nonNull(s.contact()),
                    PurchaseExports.nonNull(d.email()),
                    PurchaseExports.nonNull(d.address()),
                    PurchaseExports.nonNull(d.country()),
                    PurchaseExports.nonNull(d.website()),
                    PurchaseExports.nonNull(d.paymentTerms())));
            if (bank) {
                cells.add(PurchaseExports.nonNull(d.bankAccount()));
            }
            cells.add(PurchaseExports.nonNull(d.notes()));
            cells.add(s.lastDeliveryOn());
            cells.add(s.active() ? "In use" : "Not in use");
            table.row(cells.toArray());
            count++;
        }
        Object[] total = new Object[columns.size()];
        total[0] = count == 1 ? "1 supplier" : count + " suppliers";
        table.total(total);
        out.note(
                "Suppliers are listed by name. The last delivery is the latest purchase from them at the shops of the file"
                        + (PurchaseExports.own(run) == null ? "." : " that you recorded."));
    }

    private static boolean withBank(Prepared run) {
        return Boolean.TRUE.equals(run.scope().get(WITH_BANK));
    }
}
