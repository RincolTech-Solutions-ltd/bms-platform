package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.math.BigDecimal;
import java.net.URI;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * The Exports of slice 3c (issue #1311, slice 3c of #1243, ADR-196 addendum): Daily profit, Stock value and My stock's Not
 * selling lately. For each: who may ask for it, the filters on screen, the shops as columns with a Total last when the file
 * covers more than one, the report's own totals, no cost for someone who may not see it (blank per shop), refusal at download
 * once a permission is taken or the shops are narrowed, and a cut that is said. Every business, person and figure is
 * fabricated; the business date is the movable clock's 8 October 2026.
 */
@Import(TestReports.class)
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.push.ephemeral-keys=true",
            "db-scheduler.enabled=false",
            "bms.exports.list-rows=2"
        })
class ScreenExportsSlice3cIT extends ReportsItSupport {

    static final String PROFIT = "retail.profit.read";
    static final String SALE_READ = "retail.sale.read";
    static final String STOCK_READ = "retail.stock.read";
    static final String ADMIN = RetailTestSupport.ADMIN;
    static final String TWO = "Test Branch Two";
    static final LocalDate TODAY = LocalDate.of(2026, 10, 8);

    /** The branches every permission of the next request covers ({@code *} for all) and any permission's own scope. */
    String branches = "*";

    String scopes = null;

    @BeforeEach
    void everyBranch() {
        branches = "*";
        scopes = null;
    }

    @Override
    HttpHeaders headers(TestDatabase.Fixture t, UUID user, String permissions) {
        HttpHeaders h = super.headers(t, user, permissions);
        h.set("X-Dev-Branch-Ids", branches);
        if (scopes != null) {
            h.set("X-Dev-Scopes", scopes);
        }
        return h;
    }

    static String perms(String... p) {
        return String.join(",", p);
    }

    static Map<String, Object> params(Object... pairs) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            out.put(String.valueOf(pairs[i]), pairs[i + 1]);
        }
        return out;
    }

    ResponseEntity<JsonNode> ask(
            TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("export_key", key);
        body.put("format", "xlsx");
        body.put("params", p);
        return http.exchange(
                "/api/v1/exports",
                HttpMethod.POST,
                new HttpEntity<>(body, headers(t, user, permissions)),
                JsonNode.class);
    }

    JsonNode made(TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p)
            throws InterruptedException {
        ResponseEntity<JsonNode> posted = ask(t, user, permissions, key, p);
        assertThat(posted.getStatusCode().value()).as("%s", posted.getBody()).isEqualTo(202);
        drain();
        JsonNode done = call(
                        HttpMethod.GET,
                        "/api/v1/exports/" + posted.getBody().get("id").asString(),
                        t,
                        user,
                        permissions)
                .getBody();
        assertThat(done.get("status").asString()).as("%s", done).isEqualTo("ready");
        return done;
    }

    ResponseEntity<JsonNode> downloadUrl(TestDatabase.Fixture t, UUID user, String permissions, JsonNode export) {
        return http.exchange(
                "/api/v1/documents/" + export.get("document_id").asString() + "/download-url",
                HttpMethod.POST,
                new HttpEntity<>(headers(t, user, permissions)),
                JsonNode.class);
    }

    XlsxReader workbook(TestDatabase.Fixture t, UUID user, String permissions, JsonNode export) {
        ResponseEntity<JsonNode> url = downloadUrl(t, user, permissions, export);
        assertThat(url.getStatusCode().value()).as("%s", url.getBody()).isEqualTo(200);
        HttpHeaders h = new HttpHeaders();
        h.add("X-Tenant", t.slug());
        ResponseEntity<byte[]> file = http.exchange(
                URI.create(http.getRootUri() + url.getBody().get("url").asString()),
                HttpMethod.GET,
                new HttpEntity<>(h),
                byte[].class);
        assertThat(file.getStatusCode().value()).isEqualTo(200);
        return XlsxReader.read(file.getBody());
    }

    XlsxReader workbook(TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p)
            throws InterruptedException {
        return workbook(t, user, permissions, made(t, user, permissions, key, p));
    }

    /** Every sheet's name and cells as one text; with {@code parameters} the Parameters sheet, where the notes are. */
    static String text(XlsxReader book, boolean parameters) {
        return book.sheets.stream()
                .filter(s -> parameters || !s.name().equals("Parameters"))
                .flatMap(s -> Stream.concat(
                        Stream.of(s.name()),
                        s.rows().stream().flatMap(r -> r.values().stream()).map(c -> String.valueOf(c.value()))))
                .collect(Collectors.joining(" | "));
    }

    String data(TestDatabase.Fixture t, UUID user, String permissions, String key, Map<String, Object> p)
            throws Exception {
        return text(workbook(t, user, permissions, key, p), false);
    }

    /** The rows of a sheet by column letter. */
    static List<Map<String, String>> rows(XlsxReader.Sheet sheet) {
        List<Map<String, String>> out = new ArrayList<>();
        for (Map<String, XlsxReader.Cell> row : sheet.rows()) {
            Map<String, String> byColumn = new HashMap<>();
            row.forEach((ref, c) -> byColumn.put(ScreenExportsSlice2IT.column(ref), c.value()));
            out.add(byColumn);
        }
        return out;
    }

    /** The column letter of a heading. */
    static String columnOf(XlsxReader.Sheet sheet, String heading) {
        return ScreenExportsSlice2IT.headings(sheet, heading).entrySet().stream()
                .filter(e -> heading.equals(e.getValue()))
                .findFirst()
                .orElseThrow()
                .getKey();
    }

    /** The figure under {@code heading} on the first row that holds {@code key} in any cell. */
    static BigDecimal figure(XlsxReader.Sheet sheet, String key, String heading) {
        String col = columnOf(sheet, heading);
        return rows(sheet).stream()
                .filter(r -> r.containsValue(key) && r.get(col) != null)
                .findFirst()
                .map(r -> new BigDecimal(r.get(col)))
                .orElseThrow(() -> new AssertionError("no row " + key + " under " + heading + " in " + sheet.name()));
    }

    /** A file made over every shop is refused at download (hidden, 404) once the person's shops are narrowed. */
    void refusedOnceNarrowed(TestDatabase.Fixture t, String permissions, String key, Map<String, Object> p)
            throws Exception {
        UUID user = UUID.randomUUID();
        JsonNode every = made(t, user, permissions, key, p);
        branches = t.headOffice().toString();
        assertThat(downloadUrl(t, user, permissions, every).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        branches = "*";
    }

    record Biz(TestDatabase.Fixture t, RetailTestSupport api, UUID product, UUID still) {}

    /**
     * A shop business: an item stocked at 600 and sold at 1,000, two sold in each shop; an item at 400 and 700 that never
     * sold. Both were added long before the selling window.
     */
    Biz biz() {
        TestDatabase.Fixture t = TestDatabase.tenant("sx3c", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        UUID product = api.product("SX3C-01", 600, 1000);
        UUID still = api.product("SX3C-QUIET", 400, 700);
        for (UUID shop : List.of(t.headOffice(), t.secondBranch())) {
            api.stockUp(shop, product, "10");
            api.stockUp(shop, still, "5");
            ResponseEntity<JsonNode> sold = api.sell(shop, "cash", product, "2");
            assertThat(sold.getStatusCode().is2xxSuccessful())
                    .as("%s", sold.getBody())
                    .isTrue();
        }
        old(product);
        old(still);
        return new Biz(t, api, product, still);
    }

    static void old(UUID product) {
        TestDatabase.owner()
                .sql("UPDATE retail_products SET created_at = TIMESTAMPTZ '2026-01-01 08:00:00+00' WHERE id = ?")
                .param(product)
                .update();
    }

    // ---- daily profit
    // ------------------------------------------------------------------------------------------------

    @Test
    void dailyProfitHasEachDayAsADateTheReportsOwnTotalAndAColumnPerShop() throws Exception {
        Biz b = biz();
        String key = "retail.export.daily_profit";
        UUID owner = UUID.randomUUID();
        XlsxReader book = workbook(b.t(), owner, PROFIT, key, Map.of());
        assertThat(text(book, false)).contains("Profit by day", "Profit by shop", TWO, "Total");

        // Each shop sold 2 at 1,000. The stock counted in is a stock count difference, so the profit is read back from
        // the shop table: the two shops alike, the Totals the report's own and equal to them added up.
        XlsxReader.Sheet days = ScreenExportsSlice2IT.sheet(book, "Profit by day");
        assertThat(figure(days, "Total", "Sales (UGX)")).isEqualByComparingTo("4000");
        XlsxReader.Sheet shops = ScreenExportsSlice2IT.sheet(book, "Profit by shop");
        BigDecimal head = figure(shops, "Head Office", "Profit (UGX)");
        BigDecimal two = figure(shops, TWO, "Profit (UGX)");
        assertThat(head).isEqualByComparingTo(two).isPositive();
        assertThat(figure(shops, "Total", "Profit (UGX)")).isEqualByComparingTo(head.add(two));
        assertThat(figure(days, "Total", "Profit (UGX)")).isEqualByComparingTo(head.add(two));
        // The day is a real date (an Excel serial number), its weekday beside it in words.
        String dayCol = columnOf(days, "Day");
        String serial = String.valueOf(ChronoUnit.DAYS.between(LocalDate.of(1899, 12, 30), TODAY));
        assertThat(rows(days)).anySatisfy(r -> {
            assertThat(r.get(dayCol)).isEqualTo(serial);
            assertThat(r).containsValue("Thursday");
        });
        XlsxReader.Sheet byDayAndShop = ScreenExportsSlice2IT.sheet(book, "Profit by day and shop");
        assertThat(figure(byDayAndShop, "Thursday", TWO + " (UGX)")).isEqualByComparingTo(two);
        assertThat(figure(byDayAndShop, "Total", "Total (UGX)")).isEqualByComparingTo(head.add(two));

        // One shop on screen: the other is not in the file, and there are no shop columns.
        assertThat(data(
                        b.t(),
                        owner,
                        PROFIT,
                        key,
                        params("branch_id", List.of(b.t().headOffice().toString()))))
                .contains("Profit by day")
                .doesNotContain(TWO, "Profit by shop");

        // Not their screen without profit read; days the wrong way round are refused as on the screen.
        assertThat(ask(b.t(), owner, SALE_READ, key, Map.of()).getStatusCode().value())
                .isEqualTo(403);
        assertThat(ask(b.t(), owner, PROFIT, key, params("from", "2026-10-08", "to", "2026-10-01"))
                        .getStatusCode()
                        .value())
                .isEqualTo(422);

        // Profit read taken away: the file is refused at download, as one that does not exist.
        JsonNode file = made(b.t(), owner, PROFIT, key, Map.of());
        assertThat(downloadUrl(b.t(), owner, SALE_READ, file).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);

        refusedOnceNarrowed(b.t(), PROFIT, key, Map.of());
    }

    // ---- stock value
    // -------------------------------------------------------------------------------------------------

    @Test
    void stockValueShowsCostOnlyWhereItMayBeSeenAndSaysWhenTheItemsAreCut() throws Exception {
        Biz b = biz();
        String key = "retail.export.valuation";
        String full = perms(STOCK_READ, PROFIT);

        UUID owner = UUID.randomUUID();
        XlsxReader book = workbook(b.t(), owner, full, key, Map.of());
        assertThat(text(book, false))
                .contains("Stock value by shop", "Stock value by category", "At buying price (UGX)", TWO, "SX3C-01");
        // 8 left at 600 and 5 at 400 in each shop: 6,800 at cost a shop, 13,600 over both, the report's own totals.
        XlsxReader.Sheet shops = ScreenExportsSlice2IT.sheet(book, "Stock value by shop");
        assertThat(figure(shops, "Head Office", "At buying price (UGX)")).isEqualByComparingTo("6800");
        assertThat(figure(shops, "Total", "At buying price (UGX)")).isEqualByComparingTo("13600");
        assertThat(figure(shops, "Total", "At selling price (UGX)")).isEqualByComparingTo("23000");
        // The categories with every shop in its own column and a Total last.
        assertThat(text(book, false)).contains("Total (UGX)", TWO + " (UGX)");

        // The items are cut at two rows here: the file says so, and the Total is every row's.
        String notes = text(book, true);
        assertThat(notes)
                .contains(
                        "Stock value by item: the first 2 of 4 rows are in this file. Narrow the shop or the filters for"
                                + " the rest.");
        XlsxReader.Sheet items = ScreenExportsSlice2IT.sheet(book, "Stock value by item");
        assertThat(ScreenExportsSlice2IT.totalRow(items, "At buying price (UGX)"))
                .isEqualByComparingTo("13600")
                .isGreaterThan(ScreenExportsSlice3IT.sumOf(items, "At buying price (UGX)"));

        // A storekeeper: the stock, no selling price, no cost, no value.
        UUID clerk = UUID.randomUUID();
        assertThat(data(b.t(), clerk, STOCK_READ, key, Map.of()))
                .contains("SX3C-01", "In stock")
                .doesNotContain("At buying price (UGX)", "Selling price (UGX)", "Stock value by shop");

        // Cost in the head office only: the other shop's cost and value are blank, the file says so, and there is no
        // table of every shop's value.
        scopes = PROFIT + "=" + b.t().headOffice();
        XlsxReader mixed = workbook(b.t(), UUID.randomUUID(), full, key, Map.of());
        assertThat(text(mixed, true))
                .contains("Some figures are blank for the shops whose cost you may not see.")
                .doesNotContain("Total (UGX)");
        XlsxReader.Sheet mixedShops = ScreenExportsSlice2IT.sheet(mixed, "Stock value by shop");
        String atCost = columnOf(mixedShops, "At buying price (UGX)");
        assertThat(rows(mixedShops)).anySatisfy(r -> {
            assertThat(r).containsValue(TWO);
            assertThat(r.get(atCost)).as("the second shop's cost").isNullOrEmpty();
        });
        assertThat(figure(mixedShops, "Head Office", "At buying price (UGX)")).isEqualByComparingTo("6800");
        scopes = null;

        // Made with cost, fetched without it: refused, as one that does not exist.
        JsonNode withCost = made(b.t(), owner, full, key, Map.of());
        assertThat(downloadUrl(b.t(), owner, STOCK_READ, withCost).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        // Made with the selling price, fetched by a storekeeper: refused too.
        UUID seller = UUID.randomUUID();
        JsonNode withPrice = made(b.t(), seller, perms(STOCK_READ, "retail.sale.create"), key, Map.of());
        assertThat(downloadUrl(b.t(), seller, STOCK_READ, withPrice).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);

        assertThat(ask(b.t(), clerk, SALE_READ, key, Map.of()).getStatusCode().value())
                .isEqualTo(403);
        refusedOnceNarrowed(b.t(), STOCK_READ, key, Map.of());
    }

    // ---- not selling lately
    // ------------------------------------------------------------------------------------------

    @Test
    void notSellingListsOneShopsQuietItemsWithWhereTheyStillSell() throws Exception {
        Biz b = biz();
        String key = "retail.export.not_selling";
        // Sold only in the second shop: quiet at the head office, and it says where it still sells.
        UUID elsewhere = b.api().product("SX3C-THERE", 300, 500);
        b.api().stockUp(b.t().headOffice(), elsewhere, "4");
        b.api().stockUp(b.t().secondBranch(), elsewhere, "4");
        assertThat(b.api()
                        .sell(b.t().secondBranch(), "cash", elsewhere, "1")
                        .getStatusCode()
                        .is2xxSuccessful())
                .isTrue();
        old(elsewhere);
        Map<String, Object> head =
                params("branch_id", List.of(b.t().headOffice().toString()));

        UUID clerk = UUID.randomUUID();
        XlsxReader book = workbook(b.t(), clerk, STOCK_READ, key, head);
        String all = text(book, true);
        assertThat(all)
                .contains("Not selling lately", "SX3C-QUIET", "SX3C-THERE", "Head Office", "No sale here in the last")
                .doesNotContain("SX3C-01");
        XlsxReader.Sheet list = ScreenExportsSlice2IT.sheet(book, "Not selling lately");
        String sellsAt = columnOf(list, "Still sells at");
        assertThat(rows(list)).anySatisfy(r -> {
            assertThat(r).containsValue("SX3C-THERE");
            assertThat(r.get(sellsAt)).isEqualTo(TWO);
        });
        String stock = columnOf(list, "In stock");
        assertThat(rows(list)).anySatisfy(r -> {
            assertThat(r).containsValue("SX3C-QUIET");
            assertThat(new BigDecimal(r.get(stock))).isEqualByComparingTo("5");
        });

        // The hidden items, as the Show hidden switch: none until one is hidden.
        Map<String, Object> hidden =
                params("branch_id", List.of(b.t().headOffice().toString()), "hidden", "yes");
        assertThat(data(b.t(), clerk, STOCK_READ, key, hidden)).doesNotContain("SX3C-QUIET");
        ResponseEntity<JsonNode> hid = b.api()
                .call(
                        HttpMethod.POST,
                        "/stock/not-selling/hide",
                        Map.of("branch_id", b.t().headOffice(), "product_id", b.still()),
                        ADMIN,
                        "*",
                        Map.of());
        assertThat(hid.getStatusCode()).as("%s", hid.getBody()).isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(data(b.t(), clerk, STOCK_READ, key, hidden)).contains("Hidden until", "SX3C-QUIET");
        assertThat(data(b.t(), clerk, STOCK_READ, key, head))
                .contains("SX3C-THERE")
                .doesNotContain("SX3C-QUIET");

        // A third quiet item: the list is cut at two rows here, and the file says there are more.
        UUID third = b.api().product("SX3C-STILL", 50, 100);
        b.api().stockUp(b.t().headOffice(), third, "1");
        UUID fourth = b.api().product("SX3C-STILL2", 50, 100);
        b.api().stockUp(b.t().headOffice(), fourth, "1");
        old(third);
        old(fourth);
        assertThat(text(workbook(b.t(), UUID.randomUUID(), STOCK_READ, key, head), true))
                .contains("Not selling lately: the 2 items with the most stock are in this file, and there are more.");

        // A shop's own list: All shops, or no stock read, is refused as on the screen.
        assertThat(ask(b.t(), clerk, STOCK_READ, key, Map.of()).getStatusCode().value())
                .isEqualTo(422);
        assertThat(ask(b.t(), clerk, SALE_READ, key, head).getStatusCode().value())
                .isEqualTo(403);

        // Still sells at names the shops the maker could see: narrowed to the head office, the file is refused.
        refusedOnceNarrowed(b.t(), STOCK_READ, key, head);
    }
}
