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
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * "Sold as" in the files of All sales and of Sales analysis (issue #1817, ADR-255): a column on each sale, a table of Retail and
 * each price list, and the items by how they were sold. A file with no sale at a price list says nothing of it. Every
 * business, person and figure is fabricated. The pen costs 30, sells at 100 and is in the list at 80; the book costs 50, sells
 * at 200 and is not in it.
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
class ScreenExportsSoldAsIT extends ScreenExportsItSupport {

    static final String SALES = "retail.export.sales";
    static final String ANALYSIS = "retail.export.sales_analysis";
    static final String NO_PROFIT = perms("retail.sale.read", "retail.sale.all_sellers");
    static final String FULL = perms(NO_PROFIT, "retail.profit.read");
    static final String OWNER = RetailTestSupport.ADMIN + ",retail.pricelist.manage,retail.pricelist.use";
    static final String PEN = "Test Product SAX-PEN";

    record Biz(TestDatabase.Fixture t, RetailTestSupport api, UUID pen, UUID book) {}

    static JsonNode ok(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode().is2xxSuccessful()).as("%s", r.getBody()).isTrue();
        return r.getBody();
    }

    Biz biz() {
        TestDatabase.Fixture t = TestDatabase.tenant("sax", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        String etag = api.get("/settings/capabilities", "core.settings.manage")
                .getHeaders()
                .getETag();
        ok(api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("price_lists", true),
                "core.settings.manage",
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag)));
        UUID pen = api.product("SAX-PEN", 30, 100);
        UUID book = api.product("SAX-BOOK", 50, 200);
        api.stockUp(t.headOffice(), pen, "100");
        api.stockUp(t.headOffice(), book, "100");
        Biz b = new Biz(t, api, pen, book);
        sell(b, null, List.of(pen));
        return b;
    }

    static UUID wholesale(Biz b) {
        UUID list = UUID.fromString(ok(b.api().post("/price-lists", Map.of("name", "Wholesale"), OWNER))
                .get("id")
                .asString());
        String piece =
                ok(b.api().get("/products/" + b.pen(), OWNER)).get("unit_id").asString();
        ok(b.api()
                .post(
                        "/price-lists/" + list + "/items",
                        Map.of("product_id", b.pen(), "unit_id", piece, "price_minor", 80),
                        OWNER));
        // One sale of both kinds, one of the list alone.
        sell(b, list, List.of(b.pen(), b.book()));
        sell(b, list, List.of(b.pen()));
        return list;
    }

    static void sell(Biz b, UUID list, List<UUID> items) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", b.t().headOffice());
        body.put("payment_method", "cash");
        if (list != null) {
            body.put("price_list_id", list);
        }
        body.put(
                "lines",
                items.stream().map(i -> Map.of("product_id", i, "qty", "1")).toList());
        ok(b.api().postKeyed("/sales", body, OWNER, "*", UUID.randomUUID().toString()));
    }

    XlsxReader file(Biz b, String permissions, String key, Object... params) throws InterruptedException {
        return workbook(b.t(), UUID.randomUUID(), permissions, key, params(params));
    }

    @Test
    void allSalesSaysWhatEachSaleWasSoldAsAndWhatEachWayBroughtIn() throws Exception {
        Biz b = biz();
        assertThat(text(file(b, FULL, SALES, "level", "day"), false)).doesNotContain("Sold as");
        UUID list = wholesale(b);

        XlsxReader book = file(b, FULL, SALES, "level", "day");
        XlsxReader.Sheet ways = ScreenExportsSlice2IT.sheet(book, "Retail and price lists");
        assertThat(figure(ways, "Retail", "Amount sold (UGX)")).isEqualByComparingTo("300");
        assertThat(figure(ways, "Wholesale", "Amount sold (UGX)")).isEqualByComparingTo("160");
        assertThat(figure(ways, "Wholesale", "Profit (UGX)")).isEqualByComparingTo("100");
        assertThat(figure(ways, "Total", "Amount sold (UGX)")).isEqualByComparingTo("460");
        XlsxReader.Sheet sales = sheetNamed(book, "Sales");
        String col = columnOf(sales, "Sold as");
        assertThat(rows(sales).stream().map(r -> r.get(col)).filter(v -> v != null && !v.equals("Sold as")))
                .containsExactlyInAnyOrder("Retail", "Wholesale, Retail", "Wholesale");
        assertThat(figure(sales, "Total of completed sales", "Amount (UGX)")).isEqualByComparingTo("460");
        // Last, so the columns of before stay where an owner's own formulas look for them.
        assertThat(ScreenExportsSlice2IT.headings(sales, "Sold as").keySet().stream()
                        .max(java.util.Comparator.comparingInt(String::length)
                                .thenComparing(java.util.Comparator.naturalOrder())))
                .contains(col);

        // Opened on the list: its items, and the sales that hold them.
        XlsxReader one = file(b, FULL, SALES, "level", "item", "sold_as", list.toString());
        assertThat(figure(ScreenExportsSlice2IT.sheet(one, "Sales by item"), PEN, "Amount sold (UGX)"))
                .isEqualByComparingTo("160");
        XlsxReader.Sheet held = sheetNamed(one, "Sales");
        String on = columnOf(held, "Sold as");
        assertThat(rows(held).stream().map(r -> r.get(on)).filter(v -> v != null && !v.equals("Sold as")))
                .containsExactlyInAnyOrder("Wholesale, Retail", "Wholesale");
    }

    /**
     * With an item chosen, Sales by day is of the whole sales that hold it, which the item's own lines do not add up to: no
     * table of the ways then. By item both are over its lines, and the table is there (review of #1819).
     */
    @Test
    void theTableOfTheWaysIsLeftOutWhereAnItemIsChosenAndWholeSalesAreCounted() throws Exception {
        Biz b = biz();
        wholesale(b);
        for (UUID item : List.of(b.pen(), b.book())) {
            XlsxReader days = file(b, FULL, SALES, "level", "day", "product_id", item.toString());
            assertThat(text(days, false)).doesNotContain("Retail and price lists");
            // Each sale still says how it was sold, the item the list has no price for included.
            XlsxReader.Sheet sales = sheetNamed(days, "Sales");
            String col = columnOf(sales, "Sold as");
            assertThat(rows(sales).stream().map(r -> r.get(col))).contains("Wholesale, Retail");
        }
        assertThat(text(file(b, FULL, SALES, "product_id", b.pen().toString()), false))
                .doesNotContain("Retail and price lists");

        XlsxReader items =
                file(b, FULL, SALES, "level", "item", "product_id", b.pen().toString());
        assertThat(figure(ScreenExportsSlice2IT.sheet(items, "Retail and price lists"), "Total", "Amount sold (UGX)"))
                .isEqualByComparingTo(
                        figure(ScreenExportsSlice2IT.sheet(items, "Sales by item"), "Total", "Amount sold (UGX)"))
                .isEqualByComparingTo("260");
    }

    @Test
    void theAnalysisFileHasEveryItemOnceForEachWayItWasSold() throws Exception {
        Biz b = biz();
        assertThat(text(file(b, FULL, ANALYSIS), false)).doesNotContain("Sold as");
        wholesale(b);
        XlsxReader book = file(b, FULL, ANALYSIS);
        XlsxReader.Sheet ways = ScreenExportsSlice2IT.sheet(book, "Retail and price lists");
        assertThat(figure(ways, "Wholesale", "Sales (UGX)")).isEqualByComparingTo("160");
        assertThat(figure(ways, "Total", "Sales (UGX)")).isEqualByComparingTo("460");
        XlsxReader.Sheet items = ScreenExportsSlice2IT.sheet(book, "Items by how they were sold");
        String col = columnOf(items, "Sold as");
        String amount = columnOf(items, "Sales (UGX)");
        assertThat(rows(items).stream().filter(r -> r.containsValue(PEN)).map(r -> r.get(col) + " " + r.get(amount)))
                .containsExactly("Retail 100", "Wholesale 160");

        String plain = text(file(b, NO_PROFIT, ANALYSIS), false);
        assertThat(plain).contains("Sold as").doesNotContain("rofit", "Margin");
    }

    /** The sheet of exactly this name: Sales, not Sales by day. */
    static XlsxReader.Sheet sheetNamed(XlsxReader book, String name) {
        return book.sheets.stream()
                .filter(s -> s.name().equals(name))
                .findFirst()
                .orElseThrow();
    }
}
