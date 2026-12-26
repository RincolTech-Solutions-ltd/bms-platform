package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * The Exports of slice 3d (issue #1316, ADR-196 addendum): Stock health's damage and use share, the sales analysis's slow
 * movers and items not sold, and Margins' price changes. For each: who may ask for it, the filters on screen, the shops as
 * columns when the file covers more than one, a cut that is said, and refusal at download once a permission is taken or the
 * shops are narrowed. Every business, person and figure is fabricated; the business date is the movable clock's 8 October
 * 2026.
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
class ScreenExportsSlice3dIT extends ScreenExportsItSupport {

    static final String PROFIT = "retail.profit.read";
    static final String SALE_READ = "retail.sale.read";
    static final String ALL_SELLERS = "retail.sale.all_sellers";
    static final String STOCK_READ = "retail.stock.read";
    static final String ADMIN = RetailTestSupport.ADMIN;
    static final String TWO = "Test Branch Two";

    record Biz(TestDatabase.Fixture t, RetailTestSupport api, UUID sold, List<UUID> quiet) {}

    /**
     * A shop business: an item stocked at 600 and sold at 1,000, two sold in each shop, and three items stocked in each shop
     * that never sold. All were added long before the selling window.
     */
    Biz biz() {
        TestDatabase.Fixture t = TestDatabase.tenant("sx3d", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        UUID sold = api.product("SX3D-01", 600, 1000);
        List<UUID> quiet = List.of(
                api.product("SX3D-QA", 400, 700), api.product("SX3D-QB", 400, 700), api.product("SX3D-QC", 400, 700));
        for (UUID shop : List.of(t.headOffice(), t.secondBranch())) {
            api.stockUp(shop, sold, "10");
            quiet.forEach(q -> api.stockUp(shop, q, "5"));
            ResponseEntity<JsonNode> sale = api.sell(shop, "cash", sold, "2");
            assertThat(sale.getStatusCode().is2xxSuccessful())
                    .as("%s", sale.getBody())
                    .isTrue();
        }
        old(sold);
        quiet.forEach(ScreenExportsSlice3dIT::old);
        return new Biz(t, api, sold, quiet);
    }

    static void old(UUID product) {
        TestDatabase.owner()
                .sql("UPDATE retail_products SET created_at = TIMESTAMPTZ '2026-01-01 08:00:00+00' WHERE id = ?")
                .param(product)
                .update();
    }

    /** Damage or use of one item at a shop, recorded on the business day. */
    static void usage(Biz b, UUID shop, String kind, UUID product, String qty) {
        ResponseEntity<JsonNode> made = b.api()
                .postKeyed(
                        "/usage",
                        Map.of(
                                "branch_id",
                                shop,
                                "kind",
                                kind,
                                "reason",
                                "Test water damage",
                                "lines",
                                List.of(Map.of("product_id", product, "qty", qty))),
                        ADMIN,
                        "*",
                        UUID.randomUUID().toString());
        assertThat(made.getStatusCode().is2xxSuccessful())
                .as("%s", made.getBody())
                .isTrue();
    }

    // ---- damage and use share
    // ----------------------------------------------------------------------------------------

    @Test
    void damageShareIsForProfitReadersWithEachShopInItsOwnColumnAndSaysWhenTheItemsAreCut() throws Exception {
        Biz b = biz();
        usage(b, b.t().headOffice(), "damaged", b.sold(), "1");
        usage(b, b.t().headOffice(), "used", b.quiet().get(0), "1");
        usage(b, b.t().secondBranch(), "damaged", b.sold(), "2");
        String key = "retail.export.damage_share";
        UUID owner = UUID.randomUUID();

        XlsxReader book = workbook(b.t(), owner, PROFIT, key, Map.of());
        assertThat(text(book, false))
                .contains("Damage and use by shop", "Damage and use by item", "Head Office", TWO, "SX3D-01");
        // Each shop's own damage, and the item's damage with a column per shop and a Total last.
        XlsxReader.Sheet shops = ScreenExportsSlice2IT.sheet(book, "Damage and use by shop");
        assertThat(figure(shops, "Head Office", "Damaged")).isEqualByComparingTo("1");
        assertThat(figure(shops, TWO, "Damaged")).isEqualByComparingTo("2");
        assertThat(figure(shops, "Head Office", "Used")).isEqualByComparingTo("1");
        XlsxReader.Sheet byShop = ScreenExportsSlice2IT.sheet(book, "Damaged by item and shop");
        assertThat(figure(byShop, "SX3D-01", TWO)).isEqualByComparingTo("2");
        assertThat(figure(byShop, "SX3D-01", "Total")).isEqualByComparingTo("3");
        // No Total row: it would add units of different items (review of #1320). "Total" is the heading only, and the
        // file says why.
        assertThat(rows(byShop).stream().filter(r -> r.containsValue("Total")).count())
                .isEqualTo(1);
        assertThat(text(book, true)).contains("Damaged by item and shop has no Total row");

        // The items are cut at two rows here, and the file says so.
        assertThat(text(book, true)).contains("Damage and use by item: the first 2 of ");

        // One shop on screen: the other is not in the file, and there are no shop columns.
        assertThat(data(
                        b.t(),
                        owner,
                        PROFIT,
                        key,
                        params("branch_id", List.of(b.t().headOffice().toString()))))
                .contains("Damage and use by shop")
                .doesNotContain(TWO, "Damaged by item and shop");

        // Profit read in the head office only: the other shop is in no row of the file, and asking for it is not found.
        scopes = PROFIT + "=" + b.t().headOffice();
        assertThat(data(b.t(), UUID.randomUUID(), PROFIT, key, Map.of())).doesNotContain(TWO);
        assertThat(ask(
                                b.t(),
                                UUID.randomUUID(),
                                PROFIT,
                                key,
                                params("branch_id", List.of(b.t().secondBranch().toString())))
                        .getStatusCode()
                        .value())
                .isEqualTo(404);
        scopes = null;

        // Not their section without profit read; days the wrong way round are refused as on the screen.
        assertThat(ask(b.t(), owner, STOCK_READ, key, Map.of()).getStatusCode().value())
                .isEqualTo(403);
        assertThat(ask(b.t(), owner, PROFIT, key, params("from", "2026-10-08", "to", "2026-10-01"))
                        .getStatusCode()
                        .value())
                .isEqualTo(422);

        // Profit read taken away: the file is refused at download, as one that does not exist.
        JsonNode file = made(b.t(), owner, PROFIT, key, Map.of());
        assertThat(downloadUrl(b.t(), owner, STOCK_READ, file).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);

        refusedOnceNarrowed(b.t(), PROFIT, key, Map.of());
    }

    // ---- sales analysis: slow movers and items not sold
    // --------------------------------------------------------------

    @Test
    void theStockedListsNeedStockReadAndTheirValueNeedsProfit() throws Exception {
        Biz b = biz();
        String key = "retail.export.sales_analysis";
        String full = perms(SALE_READ, ALL_SELLERS, PROFIT, STOCK_READ);
        UUID owner = UUID.randomUUID();

        XlsxReader book = workbook(b.t(), owner, full, key, params("slow_days", 14));
        assertThat(text(book, false))
                .contains("Slow movers, no sale in 14 days", "Items not sold in the period", "SX3D-Q", "In stock");
        XlsxReader.Sheet unsold = ScreenExportsSlice2IT.sheet(book, "Items not sold");
        assertThat(ScreenExportsSlice2IT.headings(unsold, "Stock at selling price (UGX)"))
                .containsValue("Stock at selling price (UGX)");
        // Three items never sold, cut at two rows: the file says so for both lists.
        assertThat(text(book, true))
                .contains(
                        "Items not sold in the period: the first 2 of",
                        "Slow movers, no sale in 14 days: the first 2 of");

        // Stock read but no profit: the lists, no value at price.
        String noProfit = perms(SALE_READ, ALL_SELLERS, STOCK_READ);
        assertThat(data(b.t(), UUID.randomUUID(), noProfit, key, Map.of()))
                .contains("Items not sold in the period", "SX3D-Q")
                .doesNotContain("Stock at selling price");

        // No stock read: neither list is in the file.
        String noStock = perms(SALE_READ, ALL_SELLERS, PROFIT);
        assertThat(data(b.t(), UUID.randomUUID(), noStock, key, Map.of()))
                .doesNotContain("Slow movers", "Items not sold", "SX3D-Q");

        // Slow days outside the screen's 7 to 180 are refused.
        assertThat(ask(b.t(), owner, full, key, params("slow_days", 5))
                        .getStatusCode()
                        .value())
                .isEqualTo(422);

        // Stock read taken away: a file with the stocked lists is refused at download.
        JsonNode file = made(b.t(), owner, full, key, Map.of());
        assertThat(downloadUrl(b.t(), owner, noStock, file).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        // Stock read narrowed from both shops to one, sales read unchanged: refused too (review of #1320).
        scopes = STOCK_READ + "=" + b.t().headOffice();
        assertThat(downloadUrl(b.t(), owner, full, file).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        scopes = null;
        assertThat(downloadUrl(b.t(), owner, full, file).getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    // ---- margins: price changes
    // --------------------------------------------------------------------------------------

    @Test
    void marginsSayEachPriceChangeWithTheSalesBeforeAndFromIt() throws Exception {
        Biz b = biz();
        ResponseEntity<JsonNode> changed =
                b.api().editPrices(b.sold(), Map.of("sell_minor", 1_100, "reason", "Test new price"), ADMIN);
        assertThat(changed.getStatusCode().is2xxSuccessful())
                .as("%s", changed.getBody())
                .isTrue();
        // The change three days before the business day: the four sold today are from the change. The price history is
        // append-only, so it is moved back with bms.allow_mutation on, the guard's one way round.
        TestDatabase.owner()
                .sql("DO $$ BEGIN PERFORM set_config('bms.allow_mutation', 'on', true);"
                        + " UPDATE retail_price_history SET created_at = TIMESTAMPTZ '2026-10-05 08:00:00+00'"
                        + " WHERE product_id = '" + b.sold() + "' AND source <> 'initial'; END $$")
                .update();

        String key = "retail.export.margins";
        XlsxReader book = workbook(b.t(), UUID.randomUUID(), PROFIT, key, Map.of());
        XlsxReader.Sheet changes = ScreenExportsSlice2IT.sheet(book, "Price changes");
        assertThat(figure(changes, "SX3D-01", "New price (UGX)")).isEqualByComparingTo("1100");
        assertThat(figure(changes, "SX3D-01", "Old price (UGX)")).isEqualByComparingTo("1000");
        assertThat(figure(changes, "SX3D-01", "Sold from the change")).isEqualByComparingTo("4");
        assertThat(figure(changes, "SX3D-01", "Sold before")).isEqualByComparingTo("0");
        assertThat(text(book, false)).doesNotContain("SX3D-QA");
    }

    /**
     * Issue #1582, ADR-041 amendment: as on screen, an item a closed shop sold is not in Items not sold, and the closed shop's
     * stock is not counted. SX3D-QA sold in the second shop, which then closed; each shop holds 5 of the other two.
     */
    @Test
    void theStockedListsCountAClosedShopsSalesAndNotItsStock() throws Exception {
        Biz b = biz();
        ResponseEntity<JsonNode> sale =
                b.api().sell(b.t().secondBranch(), "cash", b.quiet().getFirst(), "1");
        assertThat(sale.getStatusCode().is2xxSuccessful())
                .as("%s", sale.getBody())
                .isTrue();
        RetailTestSupport.closeShop(b.t().secondBranch());

        XlsxReader book = workbook(
                b.t(),
                UUID.randomUUID(),
                perms(SALE_READ, ALL_SELLERS, PROFIT, STOCK_READ),
                "retail.export.sales_analysis",
                params("slow_days", 14));
        XlsxReader.Sheet unsold = ScreenExportsSlice2IT.sheet(book, "Items not sold");
        assertThat(rows(unsold)).noneSatisfy(r -> assertThat(r).containsValue("SX3D-QA"));
        assertThat(figure(unsold, "SX3D-QB", "In stock")).isEqualByComparingTo("5");
        assertThat(figure(unsold, "SX3D-QC", "In stock")).isEqualByComparingTo("5");
    }
}
