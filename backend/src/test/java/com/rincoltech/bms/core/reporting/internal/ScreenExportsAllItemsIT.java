package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * Export on All sales, All items (issue #1616, review of #1617): {@code retail.export.sales} at the item level with no chain, as
 * the All items screen asks for it, with and without the salesperson, and Day by day's export with the salesperson. Each item
 * row has its sales, the quantity sold and the amount; the Total counts each sale once, though a sale holds several items, and
 * its amount and profit are those of the sales. Every business, person and figure is fabricated. Product A costs 1,500 and
 * sells for 2,000; product B costs 100 and sells for 300.
 */
@Import(TestReports.class)
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.push.ephemeral-keys=true",
            "db-scheduler.enabled=false"
        })
class ScreenExportsAllItemsIT extends ScreenExportsItSupport {

    static final String KEY = "retail.export.sales";
    static final String FULL = perms("retail.sale.read", "retail.sale.all_sellers", "retail.profit.read");
    static final String A = "Test Product AIX-A";
    static final String B = "Test Product AIX-B";

    record Biz(TestDatabase.Fixture t, RetailTestSupport one, RetailTestSupport two) {}

    Biz biz() {
        TestDatabase.Fixture t = TestDatabase.tenant("aix", false, true);
        RetailTestSupport one = new RetailTestSupport(http, t);
        RetailTestSupport two = new RetailTestSupport(http, t);
        UUID a = one.product("AIX-A", 1_500, 2_000);
        UUID b = one.product("AIX-B", 100, 300);
        for (UUID shop : List.of(t.headOffice(), t.secondBranch())) {
            one.stockUp(shop, a, "50");
            one.stockUp(shop, b, "50");
        }
        sale(one, t.headOffice(), "cash", Map.of(a, "2", b, "1"));
        sale(two, t.headOffice(), "mobile_money", Map.of(a, "1", b, "4"));
        sale(one, t.secondBranch(), "cash", Map.of(b, "3"));
        return new Biz(t, one, two);
    }

    static void sale(RetailTestSupport as, UUID shop, String method, Map<UUID, String> lines) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", shop);
        body.put("payment_method", method);
        body.put(
                "lines",
                lines.entrySet().stream()
                        .map(e -> Map.of("product_id", e.getKey(), "qty", e.getValue()))
                        .toList());
        ResponseEntity<JsonNode> r = as.postKeyed(
                "/sales", body, RetailTestSupport.ADMIN, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode().value()).as("%s", r.getBody()).isEqualTo(201);
    }

    @Test
    void theItemLevelAloneHasOneRowPerItemWithItsQuantityAndATotalThatCountsEachSaleOnce() throws Exception {
        Biz b = biz();
        XlsxReader book = workbook(b.t(), UUID.randomUUID(), FULL, KEY, params("level", "item"));
        XlsxReader.Sheet items = ScreenExportsSlice2IT.sheet(book, "Sales by item");
        assertThat(figure(items, A, "Sales")).isEqualByComparingTo("2");
        assertThat(figure(items, A, "Quantity sold")).isEqualByComparingTo("3");
        assertThat(figure(items, A, "Amount sold (UGX)")).isEqualByComparingTo("6000");
        assertThat(figure(items, A, "Profit (UGX)")).isEqualByComparingTo("1500");
        assertThat(figure(items, B, "Sales")).isEqualByComparingTo("3");
        assertThat(figure(items, B, "Quantity sold")).isEqualByComparingTo("8");
        assertThat(figure(items, B, "Amount sold (UGX)")).isEqualByComparingTo("2400");
        // Three sales, not the five an item at a time would count; the amount and profit of the three sales.
        assertThat(figure(items, "Total", "Sales")).isEqualByComparingTo("3");
        assertThat(figure(items, "Total", "Quantity sold")).isEqualByComparingTo("11");
        assertThat(figure(items, "Total", "Amount sold (UGX)")).isEqualByComparingTo("8400");
        assertThat(figure(items, "Total", "Profit (UGX)")).isEqualByComparingTo("3100");
        // Two shops: each its own column, the Total last (ADR-196 decision 4).
        XlsxReader.Sheet byShop = ScreenExportsSlice2IT.sheet(book, "Amount sold by shop");
        assertThat(figure(byShop, B, "Total (UGX)")).isEqualByComparingTo("2400");
    }

    @Test
    void theSalespersonNarrowsTheItemsAndTheDays() throws Exception {
        Biz b = biz();
        String two = b.two().userId().toString();
        XlsxReader items = workbook(b.t(), UUID.randomUUID(), FULL, KEY, params("level", "item", "seller_id", two));
        XlsxReader.Sheet sheet = ScreenExportsSlice2IT.sheet(items, "Sales by item");
        assertThat(figure(sheet, A, "Quantity sold")).isEqualByComparingTo("1");
        assertThat(figure(sheet, B, "Quantity sold")).isEqualByComparingTo("4");
        assertThat(figure(sheet, "Total", "Sales")).isEqualByComparingTo("1");
        assertThat(figure(sheet, "Total", "Amount sold (UGX)")).isEqualByComparingTo("3200");

        // Day by day's export with the same salesperson: the same amount.
        XlsxReader days = workbook(b.t(), UUID.randomUUID(), FULL, KEY, params("level", "day", "seller_id", two));
        XlsxReader.Sheet day = ScreenExportsSlice2IT.sheet(days, "Sales by day");
        assertThat(figure(day, "Total", "Sales")).isEqualByComparingTo("1");
        assertThat(figure(day, "Total", "Amount sold (UGX)")).isEqualByComparingTo("3200");
    }
}
