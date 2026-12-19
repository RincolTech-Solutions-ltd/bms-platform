package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.BankingRow;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.stereotype.Component;

/**
 * Export on Banking (issue #1243 slice 2, ADR-196): the bankings of {@code GET /retail/bankings} under the shop, days and
 * person on screen. The amount expected to be banked is a profit-bearing figure (ADR-055): a column only for a caller who may
 * see profit in some shop, and blank on the shops where they may not.
 */
@Component
class BankingExport extends CashRecordsExport<BankingRow> {

    static final String KEY = "retail.export.banking";

    private final CashbookRepository repo;

    BankingExport(CashbookRepository repo, CashReportsService reports, CashbookSupport support) {
        super(reports, support);
        this.repo = repo;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Banking";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/banking";
    }

    @Override
    String amountWord() {
        return "Banked";
    }

    @Override
    String recordsTitle() {
        return "Bankings";
    }

    @Override
    Set<UUID> sensitiveIn(Map<UUID, String> shops) {
        return shops.keySet().stream().filter(CashbookSupport::mayProfit).collect(Collectors.toSet());
    }

    @Override
    boolean maySeeSensitive(UUID shop) {
        return CashbookSupport.mayProfit(shop);
    }

    @Override
    List<BankingRow> page(
            Prepared run, List<UUID> branches, LocalDate from, LocalDate to, Instant after, UUID afterId) {
        return repo.bankingPage(branches, from, to, false, after, afterId, PAGE);
    }

    @Override
    Instant createdAt(BankingRow row) {
        return row.createdAt();
    }

    @Override
    boolean voided(BankingRow row) {
        return row.voided().voided();
    }

    @Override
    Rec rec(BankingRow b) {
        return new Rec(b.id(), b.branchId(), b.businessDate(), b.by(), b.byName(), b.amountMinor());
    }

    @Override
    List<Column> columns(boolean sensitive) {
        List<Column> c = new ArrayList<>(List.of(
                new Column("business_date", "Day", Kind.DATE),
                new Column("shop", "Shop", Kind.TEXT),
                new Column("amount_minor", "Banked", Kind.MONEY)));
        if (sensitive) {
            c.add(new Column("expected_minor", "Expected to bank", Kind.MONEY));
        }
        c.add(new Column("reference", "Reference", Kind.TEXT));
        c.add(new Column("by", "Recorded by", Kind.TEXT));
        c.add(new Column("imported", "From the old app", Kind.TEXT));
        return c;
    }

    @Override
    Object[] cells(BankingRow b, String shop, boolean column, boolean sensitive) {
        List<Object> c = new ArrayList<>();
        c.add(b.businessDate());
        c.add(shop);
        c.add(b.amountMinor());
        if (column) {
            c.add(sensitive ? b.expectedMinor() : null);
        }
        c.add(b.reference());
        c.add(b.byName());
        c.add(b.historical() ? "Yes" : "");
        return c.toArray();
    }
}
