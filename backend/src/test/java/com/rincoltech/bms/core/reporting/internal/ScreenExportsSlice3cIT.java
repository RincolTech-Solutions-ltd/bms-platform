package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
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
class ScreenExportsSlice3cIT extends ScreenExportsItSupport {

    static final String PROFIT = "retail.profit.read";
    static final String SALE_READ = "retail.sale.read";
    static final String STOCK_READ = "retail.stock.read";
    static final String ADMIN = RetailTestSupport.ADMIN;
    static final String TWO = "Test Branch Two";
    static final LocalDate TODAY = LocalDate.of(2026, 10, 8);

    /** The two notes of a Stock value file with something left out, one for each right (issue #1666). */
    static final String BUYING_BLANK =
            "The buying price and the stock at buying price are blank for the shops whose buying prices you may not see,"
                    + " and in every total that counts them.";

    static final String PROFIT_BLANK =
            "The stock at selling price and the profit are blank for the shops whose profit you may not see,"
                    + " and in every total that counts them.";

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

    /** Issue #1652, ADR-247: with buying prices and no profit the file has the value at cost and nothing worked out from both. */
    @Test
    void stockValueWithBuyingPricesAndNoProfitHasNoSellingValueAndNoProfit() throws Exception {
        Biz b = biz();
        String key = "retail.export.valuation";
        String costs = perms(STOCK_READ, "retail.sale.all_sellers", "retail.cost.read");
        UUID person = UUID.randomUUID();
        JsonNode file = made(b.t(), person, costs, key, Map.of());
        XlsxReader book = workbook(b.t(), person, costs, file);
        assertThat(text(book, true))
                .contains("Stock value by shop", "Stock value by category", "At buying price (UGX)", "SX3C-01")
                .doesNotContain("At selling price", "rofit", TWO + " (UGX)");
        XlsxReader.Sheet shops = ScreenExportsSlice2IT.sheet(book, "Stock value by shop");
        assertThat(figure(shops, "Head Office", "At buying price (UGX)")).isEqualByComparingTo("6800");
        assertThat(figure(shops, "Total", "At buying price (UGX)")).isEqualByComparingTo("13600");
        assertThat(ScreenExportsSlice2IT.totalRow(
                        ScreenExportsSlice2IT.sheet(book, "Stock value by item"), "At buying price (UGX)"))
                .isEqualByComparingTo("13600");

        // The role taken away, or given to someone who sees no selling price: the file is refused.
        for (String less :
                List.of(perms(STOCK_READ, "retail.sale.all_sellers"), perms(STOCK_READ, "retail.cost.read"))) {
            assertThat(downloadUrl(b.t(), person, less, file).getStatusCode())
                    .as(less)
                    .isEqualTo(HttpStatus.NOT_FOUND);
            assertThat(data(b.t(), UUID.randomUUID(), less, key, Map.of()))
                    .as(less)
                    .doesNotContain("At buying price (UGX)");
        }
        // The owner's file holds the profit, so it is not theirs to fetch.
        String full = perms(STOCK_READ, PROFIT);
        JsonNode both = made(b.t(), person, full, key, Map.of());
        assertThat(downloadUrl(b.t(), person, costs, both).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);

        // Given at one shop: the other shop is blank, and no total gives it away.
        scopes = "retail.cost.read=" + b.t().headOffice();
        XlsxReader one = workbook(b.t(), UUID.randomUUID(), costs, key, Map.of());
        assertThat(text(one, true)).contains(BUYING_BLANK).doesNotContain("rofit");
        XlsxReader.Sheet oneShops = ScreenExportsSlice2IT.sheet(one, "Stock value by shop");
        String atCost = columnOf(oneShops, "At buying price (UGX)");
        assertThat(figure(oneShops, "Head Office", "At buying price (UGX)")).isEqualByComparingTo("6800");
        assertThat(rows(oneShops)).anySatisfy(r -> {
            assertThat(r).containsValue(TWO);
            assertThat(r.get(atCost)).isNullOrEmpty();
        });
        assertThat(rows(oneShops)).anySatisfy(r -> {
            assertThat(r).containsValue("Total");
            assertThat(r.get(atCost)).isNullOrEmpty();
        });
        scopes = null;
    }

    /**
     * Profit at the head office and buying prices at the second shop: each shop's buying price is there, the selling price and
     * the profit of the second shop are not, and no total gives them away.
     */
    @Test
    void stockValueWithProfitAtOneShopAndBuyingPricesAtTheOther() throws Exception {
        Biz b = biz();
        String key = "retail.export.valuation";
        String both = perms(STOCK_READ, "retail.sale.all_sellers", PROFIT, "retail.cost.read");
        String head = b.t().headOffice().toString();
        String second = b.t().secondBranch().toString();
        scopes = PROFIT + "=" + head + ";retail.cost.read=" + second;
        UUID person = UUID.randomUUID();
        JsonNode file = made(b.t(), person, both, key, Map.of());
        XlsxReader book = workbook(b.t(), person, both, file);
        // Every buying price is there, so the file says only that the profit is missing (issue #1666).
        assertThat(text(book, true)).contains(PROFIT_BLANK).doesNotContain(BUYING_BLANK);
        XlsxReader.Sheet shops = ScreenExportsSlice2IT.sheet(book, "Stock value by shop");
        assertThat(figure(shops, "Head Office", "At buying price (UGX)")).isEqualByComparingTo("6800");
        assertThat(figure(shops, TWO, "At buying price (UGX)")).isEqualByComparingTo("6800");
        assertThat(figure(shops, "Head Office", "At selling price (UGX)")).isEqualByComparingTo("11500");
        ScreenExportsSlice2IT.headings(shops, "At buying price (UGX)").forEach((col, name) -> {
            if (name != null && (name.contains("selling price") || name.contains("rofit"))) {
                assertThat(rows(shops))
                        .filteredOn(r -> r.containsValue(TWO) || r.containsValue("Total"))
                        .as(name)
                        .isNotEmpty()
                        .allSatisfy(r -> assertThat(r.get(col)).isNullOrEmpty());
            }
        });

        // The file holds the head office's profit and the second shop's cost: losing either refuses it.
        for (String less : List.of(
                PROFIT + "=" + second + ";retail.cost.read=" + second,
                PROFIT + "=" + head + ";retail.cost.read=" + head)) {
            scopes = less;
            assertThat(downloadUrl(b.t(), person, both, file).getStatusCode())
                    .as(less)
                    .isEqualTo(HttpStatus.NOT_FOUND);
        }
        scopes = null;
    }

    /**
     * An Export asked for before ADR-247 has none of its marks: its cost was the owner's, with the profit in it. It is still made
     * and downloaded by who may see the profit, and never by a person with buying prices alone.
     */
    @Test
    void anExportAskedForBeforeBuyingPricesHadTheirOwnTickIsTheOwnersOnly() throws Exception {
        Biz b = biz();
        String full = perms(STOCK_READ, PROFIT);
        String costs = perms(STOCK_READ, "retail.sale.all_sellers", "retail.cost.read");
        Map<String, Map<String, Object>> asked =
                Map.of("retail.export.valuation", Map.of(), "retail.export.stock", params("level", "branch"));
        for (String key : asked.keySet()) {
            UUID person = UUID.randomUUID();
            ResponseEntity<JsonNode> posted = ask(b.t(), person, full, key, asked.get(key));
            assertThat(posted.getStatusCode().value())
                    .as("%s", posted.getBody())
                    .isEqualTo(202);
            String id = posted.getBody().get("id").asString();
            assertThat(TestDatabase.owner()
                            .sql("UPDATE report_runs SET scope = scope - 'buying_all' - 'buying_in' - 'value'"
                                    + " WHERE id = ?::uuid")
                            .param(id)
                            .update())
                    .as(key)
                    .isEqualTo(1);
            drain();
            JsonNode done = call(HttpMethod.GET, "/api/v1/exports/" + id, b.t(), person, full)
                    .getBody();
            assertThat(done.get("status").asString()).as("%s", done).isEqualTo("ready");
            assertThat(downloadUrl(b.t(), person, costs, done).getStatusCode())
                    .as(key)
                    .isEqualTo(HttpStatus.NOT_FOUND);
            assertThat(text(workbook(b.t(), person, full, done), false))
                    .as(key)
                    .containsIgnoringCase("at buying price")
                    .containsIgnoringCase("at selling price");
        }
    }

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
                .contains(BUYING_BLANK, PROFIT_BLANK)
                .doesNotContain("Total (UGX)");
        XlsxReader.Sheet mixedShops = ScreenExportsSlice2IT.sheet(mixed, "Stock value by shop");
        String atCost = columnOf(mixedShops, "At buying price (UGX)");
        assertThat(rows(mixedShops)).anySatisfy(r -> {
            assertThat(r).containsValue(TWO);
            assertThat(r.get(atCost)).as("the second shop's cost").isNullOrEmpty();
        });
        assertThat(figure(mixedShops, "Head Office", "At buying price (UGX)")).isEqualByComparingTo("6800");
        // A shop's item rows carry no cost or value where its cost may not be seen (review of #1318). The items are cut
        // at
        // two rows, the first shop's in database order, so cost is given in the other shop and the first shop's rows,
        // all in the file, must be blank.
        boolean headFirst =
                b.t().headOffice().toString().compareTo(b.t().secondBranch().toString()) < 0;
        UUID blankShop = headFirst ? b.t().headOffice() : b.t().secondBranch();
        UUID costShop = headFirst ? b.t().secondBranch() : b.t().headOffice();
        String blankName = headFirst ? "Head Office" : TWO;
        scopes = PROFIT + "=" + costShop;
        XlsxReader.Sheet mixedItems = ScreenExportsSlice2IT.sheet(
                workbook(b.t(), UUID.randomUUID(), full, key, Map.of()), "Stock value by item");
        scopes = PROFIT + "=" + b.t().headOffice();
        String itemCost = columnOf(mixedItems, "At buying price (UGX)");
        String itemValue = columnOf(mixedItems, "At selling price (UGX)");
        String itemPrice = columnOf(mixedItems, "Buying price (UGX)");
        assertThat(blankShop).isNotEqualTo(costShop);
        assertThat(rows(mixedItems).stream()
                        .filter(r -> r.containsValue(blankName))
                        .toList())
                .hasSize(2)
                .allSatisfy(r -> {
                    assertThat(r.get(itemCost))
                            .as("the blank shop's value at cost")
                            .isNullOrEmpty();
                    assertThat(r.get(itemValue))
                            .as("the blank shop's value at price")
                            .isNullOrEmpty();
                    assertThat(r.get(itemPrice))
                            .as("the blank shop's buying price")
                            .isNullOrEmpty();
                });
        // A category that spans both shops shows no figure: its cost is not the caller's to see everywhere.
        XlsxReader.Sheet mixedCategories = ScreenExportsSlice2IT.sheet(mixed, "Stock value by category");
        String categoryCost = columnOf(mixedCategories, "At buying price (UGX)");
        String categoryValue = columnOf(mixedCategories, "At selling price (UGX)");
        assertThat(rows(mixedCategories).stream()
                        .filter(r -> r.values().stream().anyMatch(v -> v != null && v.startsWith("Test Category")))
                        .toList())
                .isNotEmpty()
                .allSatisfy(r -> {
                    assertThat(r.get(categoryCost)).as("a category's cost").isNullOrEmpty();
                    assertThat(r.get(categoryValue)).as("a category's value").isNullOrEmpty();
                });
        scopes = null;

        // A file of the head office keeps its cost when profit read is taken away in another shop only (review of
        // #1320), and is refused once it is taken away in the head office.
        UUID narrowed = UUID.randomUUID();
        JsonNode headOnly = made(
                b.t(),
                narrowed,
                full,
                key,
                params("branch_id", List.of(b.t().headOffice().toString())));
        scopes = PROFIT + "=" + b.t().headOffice();
        assertThat(downloadUrl(b.t(), narrowed, full, headOnly).getStatusCode()).isEqualTo(HttpStatus.OK);
        scopes = PROFIT + "=" + b.t().secondBranch();
        assertThat(downloadUrl(b.t(), narrowed, full, headOnly).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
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

        // Stock read and profit in every shop, and a shop opened between the request and the run, holding stock: it is
        // missing from the shops frozen at the request, and it must not blank the totals, since cost was frozen for
        // every
        // shop (review of #1318, test asked for by the review of #1322). 6,800 at cost in each of the two shops and one
        // more at 600 in the new one.
        UUID everyShop = UUID.randomUUID();
        ResponseEntity<JsonNode> asked = ask(b.t(), everyShop, full, key, Map.of());
        assertThat(asked.getStatusCode().value()).as("%s", asked.getBody()).isEqualTo(202);
        UUID late = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO branches (id, tenant_id, code, name) VALUES (?, ?, 'LT3', 'Test Late Shop')")
                .params(late, b.t().tenantId())
                .update();
        b.api().stockUp(late, b.product(), "1");
        drain();
        JsonNode lateFile = call(
                        HttpMethod.GET,
                        "/api/v1/exports/" + asked.getBody().get("id").asString(),
                        b.t(),
                        everyShop,
                        full)
                .getBody();
        assertThat(lateFile.get("status").asString()).as("%s", lateFile).isEqualTo("ready");
        XlsxReader withLate = workbook(b.t(), everyShop, full, lateFile);
        assertThat(ScreenExportsSlice2IT.totalRow(
                        ScreenExportsSlice2IT.sheet(withLate, "Stock value by item"), "At buying price (UGX)"))
                .isEqualByComparingTo("14200");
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

    /**
     * Issue #1582, ADR-041 amendment: the file follows the screen's Show closed shops box and says what it covers. Each shop
     * holds 6,800 at cost; the second one is closed.
     */
    @Test
    void stockValueLeavesAClosedShopOutUnlessTheScreenShowsItAndSaysWhatItCovers() throws Exception {
        Biz b = biz();
        RetailTestSupport.closeShop(b.t().secondBranch());
        String key = "retail.export.valuation";
        String full = perms(STOCK_READ, PROFIT);
        UUID owner = UUID.randomUUID();

        XlsxReader open = workbook(b.t(), owner, full, key, Map.of());
        assertThat(text(open, false)).contains("SX3C-01").doesNotContain(TWO);
        assertThat(text(open, true)).contains("All open shops", "1 closed shop with stock is not counted.");
        assertThat(ScreenExportsSlice2IT.totalRow(
                        ScreenExportsSlice2IT.sheet(open, "Stock value by item"), "At buying price (UGX)"))
                .isEqualByComparingTo("6800");

        XlsxReader all = workbook(b.t(), owner, full, key, params("include_closed", "yes"));
        assertThat(text(all, true))
                .contains("All shops", "Closed shops are counted too, marked (closed).")
                .doesNotContain("All open shops", "with stock is not counted");
        XlsxReader.Sheet shops = ScreenExportsSlice2IT.sheet(all, "Stock value by shop");
        assertThat(figure(shops, TWO + " (closed)", "At buying price (UGX)")).isEqualByComparingTo("6800");
        assertThat(figure(shops, "Total", "At buying price (UGX)")).isEqualByComparingTo("13600");
        assertThat(ask(b.t(), owner, full, key, params("include_closed", "no"))
                        .getStatusCode()
                        .value())
                .isEqualTo(422);
    }
}
