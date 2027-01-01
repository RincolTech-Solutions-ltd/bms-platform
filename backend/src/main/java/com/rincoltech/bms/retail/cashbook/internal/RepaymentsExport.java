package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.ListedRepaymentRow;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.RepaymentRow;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Export on Advances' Repaid list (issue #1317, slice 3e of #1243, ADR-196): every repayment of the advances, as {@code GET
 * /retail/repayments} lists it, under the shop, days and person on screen. The person is the one who repaid, as the list
 * groups them. No figure of it carries profit.
 */
@Component
class RepaymentsExport extends CashRecordsExport<ListedRepaymentRow> {

    static final String KEY = "retail.export.repayments";
    static final String CASH_ONLY = "cash_only";
    static final Map<String, String> METHODS = Map.of("cash", "Cash", "mobile_money", "Mobile money", "bank", "Bank");

    private final CashbookRepository repo;

    RepaymentsExport(CashbookRepository repo, CashReportsService reports, CashbookSupport support) {
        super(reports, support);
        this.repo = repo;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Repayments";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/advances";
    }

    @Override
    String amountWord() {
        return "Repaid";
    }

    @Override
    String recordsTitle() {
        return "Repayments";
    }

    @Override
    List<Param> ownParams() {
        return List.of(new Param(CASH_ONLY, "text", false, "true for the repayments in cash only (issue #1870)."));
    }

    @Override
    void normaliseOwn(Map<String, Object> params, Map<String, Object> normal) {
        if ("true".equalsIgnoreCase(String.valueOf(params.get(CASH_ONLY)))) {
            normal.put(CASH_ONLY, "true");
        }
    }

    @Override
    List<ListedRepaymentRow> page(
            Prepared run, List<UUID> branches, LocalDate from, LocalDate to, Instant after, UUID afterId) {
        return repo.repaymentPage(
                branches, null, from, to, "true".equals(run.params().get(CASH_ONLY)), after, afterId, PAGE);
    }

    @Override
    Instant createdAt(ListedRepaymentRow row) {
        return row.repayment().createdAt();
    }

    @Override
    boolean voided(ListedRepaymentRow row) {
        return row.repayment().voided().voided();
    }

    @Override
    Rec rec(ListedRepaymentRow row) {
        RepaymentRow r = row.repayment();
        return new Rec(r.id(), r.branchId(), r.paidOn(), row.partyId(), row.partyName(), r.amountMinor());
    }

    @Override
    List<Column> columns(boolean sensitive) {
        return List.of(
                new Column("paid_on", "Day", Kind.DATE),
                new Column("shop", "Shop", Kind.TEXT),
                new Column("advance_no", "Advance", Kind.TEXT),
                new Column("party", "Repaid by", Kind.TEXT),
                new Column("amount_minor", "Repaid", Kind.MONEY),
                new Column("method", "Paid by", Kind.TEXT),
                new Column("by", "Recorded by", Kind.TEXT),
                new Column("imported", "From the old app", Kind.TEXT));
    }

    @Override
    Object[] cells(ListedRepaymentRow row, String shop, boolean column, boolean sensitive) {
        RepaymentRow r = row.repayment();
        return new Object[] {
            r.paidOn(),
            shop,
            row.advanceNo() == null ? "" : row.advanceNo(),
            row.partyName() == null ? "" : row.partyName(),
            r.amountMinor(),
            METHODS.getOrDefault(r.method(), r.method() == null ? "" : r.method()),
            r.byName() == null ? "" : r.byName(),
            r.historical() ? "Yes" : ""
        };
    }
}
