package com.rincoltech.bms.retail.purchasing.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.Search;
import com.rincoltech.bms.retail.purchasing.internal.BillsRepository.Row;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import com.rincoltech.bms.retail.stock.RetailCapabilities;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Export on Supplier invoices (issue #1317, slice 3e-2 of #1243, ADR-196): every invoice under the Still owing switch and
 * the search on screen, with what each still owes; voided ones listed and left out of the totals.
 */
@Component
class SupplierBillsExport extends PayableListExport<Row> {

    static final String KEY = "retail.export.supplier_bills";
    static final String OPEN_ONLY = "open_only";

    private final BillsRepository repo;

    SupplierBillsExport(
            BillsRepository repo,
            RetailBranchContext branches,
            RetailCapabilities capabilities,
            CurrentTenant tenant,
            BusinessClock clock,
            @Value(ScreenExports.SEARCH_MATCHES_SETTING) int matchesHeld) {
        super(branches, capabilities, tenant, clock, matchesHeld);
        this.repo = repo;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Supplier invoices";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/supplier-bills";
    }

    @Override
    boolean needsPurchasing() {
        return true;
    }

    @Override
    Param filterParam() {
        return new Param(OPEN_ONLY, "enum", false, "true for the invoices still owing only.", filterValues());
    }

    @Override
    List<String> filterValues() {
        return List.of("true");
    }

    @Override
    String what() {
        return "invoices";
    }

    @Override
    List<Row> page(List<UUID> filter, String choice, Search.Query search, Instant after, UUID afterId) {
        return repo.page(
                filter, null, null, "true".equals(choice), null, null, search, after, afterId, PurchaseExports.PAGE);
    }

    @Override
    UUID id(Row row) {
        return row.id();
    }

    @Override
    Instant createdAt(Row row) {
        return row.createdAt();
    }

    @Override
    UUID branchId(Row row) {
        return row.branchId();
    }

    @Override
    UUID supplierId(Row row) {
        return row.supplierId();
    }

    @Override
    String supplierName(Row row) {
        return row.supplierName();
    }

    @Override
    boolean out(Row row) {
        return "voided".equals(row.status());
    }

    @Override
    long amount(Row row) {
        return row.totalMinor();
    }

    /** What the invoice still owes: its total less what was paid and credited against it, never below nothing. */
    static long owedOf(Row row) {
        return "voided".equals(row.status())
                ? 0
                : Math.max(0, row.totalMinor() - row.paidMinor() - row.creditedMinor());
    }

    @Override
    String recordsTitle() {
        return "Supplier invoices";
    }

    @Override
    List<Column> columns() {
        return List.of(
                new Column("bill_date", "Invoice date", Kind.DATE),
                new Column("bill_no", "Invoice", Kind.TEXT),
                new Column("supplier_ref", "Supplier's number", Kind.TEXT),
                new Column("shop", "Shop", Kind.TEXT),
                new Column("supplier", "Supplier", Kind.TEXT),
                new Column("due_date", "Due on", Kind.DATE),
                new Column("status", "Status", Kind.TEXT),
                new Column("total_minor", "Total", Kind.MONEY),
                new Column("paid_minor", "Paid", Kind.MONEY),
                new Column("credited_minor", "Credited", Kind.MONEY),
                new Column("owed_minor", "Still owed", Kind.MONEY));
    }

    @Override
    Object[] cells(Row b, String shop) {
        return new Object[] {
            b.billDate(),
            PurchaseExports.nonNull(b.billNo()),
            PurchaseExports.nonNull(b.supplierRef()),
            shop,
            PurchaseExports.nonNull(b.supplierName()),
            b.dueDate(),
            "voided".equals(b.status()) ? "Voided" : owedOf(b) == 0 ? "Paid" : "Owing",
            b.totalMinor(),
            b.paidMinor(),
            b.creditedMinor(),
            owedOf(b)
        };
    }

    @Override
    long owed(Row row) {
        return owedOf(row);
    }

    @Override
    Object[] totalCells(long total, long owed) {
        return new Object[] {null, "Total of invoices not voided", null, null, null, null, null, total, null, null, owed
        };
    }

    @Override
    String byShopTitle() {
        return "Invoiced by supplier and shop";
    }

    @Override
    String amountWord() {
        return "Invoiced";
    }

    @Override
    String outNote() {
        return "Voided invoices are listed and left out of every total.";
    }
}
