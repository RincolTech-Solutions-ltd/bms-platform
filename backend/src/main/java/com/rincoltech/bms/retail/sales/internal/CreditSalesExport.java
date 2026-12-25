package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.core.reporting.ReportDefinition.Param;
import com.rincoltech.bms.core.reporting.ScreenExports;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Export on Credit sales (issue #1319, slice 3f of #1243, ADR-196): All sales' file for credit sales only, with the screen's
 * Show filter (still owing, overdue or paid) and each sale's due date. A buyer search is masked and run once at the request
 * ({@link SalesExport}). A list of debts still owing or overdue is every seller's of the shop to collect (ADR-055), so it is
 * not cut to the caller's own sales, as on the screen. The list of customers who owe (issue #1509) is, so its file, asked for with
 * {@code due}, holds the open sales of the customers on screen and only the caller's own when that is what the screen shows.
 */
@Component
class CreditSalesExport extends SalesExport {

    static final String KEY = "retail.export.credit_sales";

    CreditSalesExport(
            SalesSummaryRepository summaries,
            SalesRepository sales,
            BusinessClock clock,
            CurrentTenant tenant,
            @Value(ScreenExports.SEARCH_MATCHES_SETTING) int matchesHeld) {
        super(summaries, sales, clock, tenant, matchesHeld);
    }

    @Override
    boolean credit() {
        return true;
    }

    @Override
    public String key() {
        return KEY;
    }

    @Override
    public String fileReport() {
        return "Credit sales";
    }

    @Override
    public String screenPath() {
        return "/staff/retail/credit-sales";
    }

    @Override
    public List<Param> params() {
        return ScreenExports.common(
                SalesSummaryRepository.LEVELS,
                true,
                List.of(
                        new Param(BUYER, "text", false, "The buyer, phone or sale number searched for."),
                        new Param(
                                OWING, "enum", false, "Still owing, overdue or paid; all when absent.", OWING_CHOICES),
                        new Param(
                                DUE,
                                "enum",
                                false,
                                "The customers on screen: all who owe, late, due soon or later. Without a level or owing.",
                                DUE_CHOICES),
                        new Param("product_id", "text", false, "The item filtered on."),
                        new Param("seller_id", "text", false, "The salesperson opened above."),
                        new Param("category_id", "text", false, "The category opened above."),
                        new Param("item_id", "text", false, "The item opened above.")));
    }
}
