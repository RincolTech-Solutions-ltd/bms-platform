package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ReportOutput.Column;
import com.rincoltech.bms.core.reporting.ReportOutput.Kind;
import com.rincoltech.bms.retail.cashbook.internal.CashbookRepository.AdvanceRow;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Export on Advances (issue #1243 slice 2, ADR-196): the advances of {@code GET /retail/advances} under the shop, days and
 * person on screen, with what each has repaid and still owes; {@code open_only} keeps the advances with a balance, as the
 * screen's switch does. The person level is who recorded the advance, as on the screen. No figure of it carries profit.
 */
@Component
class AdvancesExport extends CashRecordsExport<AdvanceRow> {

    static final String KEY = "retail.export.advances";
    static final String OPEN_ONLY = "open_only";

    private final CashbookRepository repo;

    AdvancesExport(CashbookRepository repo, CashReportsService reports, CashbookSupport support) {
        super(reports, support);
        this.repo = repo;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Advances";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/advances";
    }

    @Override
    String amountWord() {
        return "Advanced";
    }

    @Override
    String recordsTitle() {
        return "Advances";
    }

    @Override
    List<Param> ownParams() {
        return List.of(new Param(OPEN_ONLY, "text", false, "true for the advances with a balance only."));
    }

    @Override
    void normaliseOwn(Map<String, Object> params, Map<String, Object> normal) {
        if ("true".equalsIgnoreCase(String.valueOf(params.get(OPEN_ONLY)))) {
            normal.put(OPEN_ONLY, "true");
        }
    }

    @Override
    boolean anyDay(Map<String, Object> normal) {
        return "true".equals(normal.get(OPEN_ONLY));
    }

    @Override
    List<AdvanceRow> page(
            Prepared run, List<UUID> branches, LocalDate from, LocalDate to, Instant after, UUID afterId) {
        // Still owing is every advance with a balance whatever its day, as on the screen: the days do not cut it.
        boolean openOnly = "true".equals(run.params().get(OPEN_ONLY));
        return repo.advancePage(
                branches, null, openOnly, openOnly ? null : from, openOnly ? null : to, after, afterId, PAGE);
    }

    @Override
    Instant createdAt(AdvanceRow row) {
        return row.createdAt();
    }

    @Override
    boolean voided(AdvanceRow row) {
        return row.voided().voided();
    }

    @Override
    Rec rec(AdvanceRow a) {
        // The person level is who recorded the advance, as the screen's Group by has it (review of #1302).
        return new Rec(a.id(), a.branchId(), a.businessDate(), a.by(), a.byName(), a.principalMinor());
    }

    @Override
    List<Column> columns(boolean sensitive) {
        return List.of(
                new Column("advance_no", "Advance", Kind.TEXT),
                new Column("business_date", "Day", Kind.DATE),
                new Column("shop", "Shop", Kind.TEXT),
                new Column("person", "Advanced to", Kind.TEXT),
                new Column("taken_by", "Taken by", Kind.TEXT),
                new Column("purpose", "Purpose", Kind.TEXT),
                new Column("principal_minor", "Advanced", Kind.MONEY),
                new Column("repaid_minor", "Repaid", Kind.MONEY),
                new Column("balance_minor", "Still owed", Kind.MONEY),
                new Column("by", "Recorded by", Kind.TEXT));
    }

    @Override
    Object[] cells(AdvanceRow a, String shop, boolean column, boolean sensitive) {
        return new Object[] {
            a.advanceNo(),
            a.businessDate(),
            shop,
            a.partyName(),
            a.takenByName(),
            a.purpose(),
            a.principalMinor(),
            a.repaidMinor(),
            a.principalMinor() - a.repaidMinor(),
            a.byName()
        };
    }
}
