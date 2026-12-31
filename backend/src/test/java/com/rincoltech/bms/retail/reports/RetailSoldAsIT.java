package com.rincoltech.bms.retail.reports;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static com.rincoltech.bms.retail.RetailTestSupport.SALES;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1817, ADR-255: what was sold as Retail and at each price list, in Sales analysis and in All sales. A line counts by
 * the price list that gave its price; Retail and the lists add up to the total of the same page. Names and amounts are
 * fabricated.
 */
class RetailSoldAsIT extends IntegrationTest {

    static final String OWNER = ADMIN + ",retail.pricelist.manage,retail.pricelist.use,retail.price.override";
    static final String PER_PIECE = "0";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    /** Costs 30, sells at 100; in the list at 80, and at 70 from 10 pieces. */
    UUID pen;
    /** Costs 50, sells at 200; not in the list. */
    UUID book;

    UUID wholesale;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-sold-as", false, true);
        api = new RetailTestSupport(http, t);
        String etag = api.get("/settings/capabilities", "core.settings.manage")
                .getHeaders()
                .getETag();
        ok(api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("price_lists", true, "units", true, "returns", true),
                "core.settings.manage",
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag)));
        pen = api.product("SA-PEN", 30, 100);
        book = api.product("SA-BOOK", 50, 200);
        for (UUID shop : List.of(t.headOffice(), t.secondBranch())) {
            api.stockUp(shop, pen, "1000");
            api.stockUp(shop, book, "1000");
        }
    }

    // ---- helpers ---------------------------------------------------------------------------

    static JsonNode ok(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode().is2xxSuccessful()).as("%s", r.getBody()).isTrue();
        return r.getBody();
    }

    /** The list Wholesale with the pen in it, open to everyone who sells. */
    void makeWholesale() {
        wholesale = UUID.fromString(ok(api.post("/price-lists", Map.of("name", "Wholesale"), OWNER))
                .get("id")
                .asString());
        String piece = ok(api.get("/products/" + pen, ADMIN)).get("unit_id").asString();
        for (Map.Entry<String, Integer> e : Map.of(PER_PIECE, 80, "10", 70).entrySet()) {
            ok(api.post(
                    "/price-lists/" + wholesale + "/items",
                    Map.of("product_id", pen, "unit_id", piece, "min_qty", e.getKey(), "price_minor", e.getValue()),
                    OWNER));
        }
    }

    static Map<String, Object> line(UUID product, String qty, Object... more) {
        Map<String, Object> l = new LinkedHashMap<>();
        l.put("product_id", product);
        l.put("qty", qty);
        for (int i = 0; i < more.length; i += 2) {
            l.put((String) more[i], more[i + 1]);
        }
        return l;
    }

    static Map<String, Object> changed(UUID product, String qty, long price) {
        return line(product, qty, "unit_price_minor", price, "price_override_reason", "Agreed at the counter");
    }

    JsonNode sell(RetailTestSupport as, String perms, UUID shop, UUID list, List<Map<String, Object>> lines) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", shop);
        b.put("payment_method", "cash");
        if (list != null) {
            b.put("price_list_id", list);
        }
        b.put("lines", lines);
        return ok(as.postKeyed("/sales", b, perms, "*", UUID.randomUUID().toString()));
    }

    void takeBack(JsonNode sale, int line, String qty) {
        ok(api.postKeyed(
                "/sales/" + sale.get("id").asString() + "/returns",
                Map.of(
                        "lines",
                        List.of(Map.of(
                                "sale_line_id",
                                sale.get("lines").get(line).get("id").asString(),
                                "qty",
                                qty,
                                "reason",
                                "defective",
                                "disposition",
                                "restock")),
                        "refund_method",
                        "cash"),
                ADMIN + ",retail.sale.return",
                "*",
                UUID.randomUUID().toString()));
    }

    /**
     * Every kind of line at once. At head office: a wholesale sale of 5 pens at 80 with a book the list has no price for (200),
     * a pen of the list changed by hand to 85, a retail sale of 2 pens at 100 and one changed by hand to 90, 10 pens at the
     * list's price from 10 (70), and a wholesale sale that is voided. At the second shop, one pen at 80.
     */
    JsonNode everyKind() {
        makeWholesale();
        UUID hq = t.headOffice();
        JsonNode mixed = sell(api, OWNER, hq, wholesale, List.of(line(pen, "5"), line(book, "1")));
        sell(api, OWNER, hq, wholesale, List.of(changed(pen, "1", 85)));
        sell(api, OWNER, hq, null, List.of(line(pen, "2")));
        sell(api, OWNER, hq, null, List.of(changed(pen, "1", 90)));
        sell(api, OWNER, hq, wholesale, List.of(line(pen, "10")));
        JsonNode voided = sell(api, OWNER, hq, wholesale, List.of(line(pen, "3")));
        ok(api.post("/sales/" + voided.get("id").asString() + "/void", Map.of("reason", "Entered twice"), ADMIN));
        sell(api, OWNER, t.secondBranch(), wholesale, List.of(line(pen, "1")));
        return mixed;
    }

    JsonNode analysis(String query, String perms) {
        return ok(api.get("/reports/sales-analysis" + query, perms));
    }

    JsonNode summary(String query, String perms) {
        return ok(api.get("/sales/summary?" + query, perms));
    }

    static long sum(JsonNode rows, String field) {
        long sum = 0;
        for (JsonNode r : rows) {
            sum += r.get(field).asLong();
        }
        return sum;
    }

    static void row(JsonNode r, String label, long sales, long count, long profit) {
        assertThat(r.get("label").asString()).isEqualTo(label);
        assertThat(r.get("sales_minor").asLong()).as("%s sales", label).isEqualTo(sales);
        assertThat(r.get("sale_count").asLong()).as("%s count", label).isEqualTo(count);
        assertThat(r.get("gross_profit_minor").asLong()).as("%s profit", label).isEqualTo(profit);
    }

    static void group(JsonNode g, String key, String label, long total, long count, long profit) {
        assertThat(g.get("key").asString()).isEqualTo(key);
        assertThat(g.get("label").asString()).isEqualTo(label);
        assertThat(g.get("total_minor").asLong()).as("%s total", label).isEqualTo(total);
        assertThat(g.get("sales_count").asLong()).as("%s count", label).isEqualTo(count);
        assertThat(g.get("profit_minor").asLong()).as("%s profit", label).isEqualTo(profit);
    }

    // ---- Sales analysis: net of goods taken back ---------------------------------------------

    @Test
    void theAnalysisSplitsEveryKindOfLineAndAddsUpToItsTotal() {
        JsonNode mixed = everyKind();
        takeBack(mixed, 0, "2");
        takeBack(mixed, 1, "1");

        JsonNode a = analysis("", OWNER);
        JsonNode ways = a.get("sold_as");
        assertThat(ways).hasSize(2);
        assertThat(ways.get(0).has("price_list_id")).isFalse();
        assertThat(ways.get(1).get("price_list_id").asString()).isEqualTo(wholesale.toString());
        // The book of the wholesale sale is Retail and came back; the pens at 100 and at 90 are Retail.
        row(ways.get(0), "Retail", 290, 3, 200);
        // 400 + 85 + 700 + 80, less the 2 pens at 80 taken back. The voided sale is in nothing.
        row(ways.get(1), "Wholesale", 1_105, 4, 655);
        assertThat(sum(ways, "sales_minor"))
                .isEqualTo(a.get("totals").get("sales_minor").asLong())
                .isEqualTo(1_395);
        assertThat(sum(ways, "gross_profit_minor"))
                .isEqualTo(a.get("totals").get("gross_profit_minor").asLong());

        // The items sold each way add up to their row.
        for (JsonNode way : ways) {
            assertThat(sum(way.get("items"), "sales_minor"))
                    .isEqualTo(way.get("sales_minor").asLong());
            assertThat(sum(way.get("items"), "gross_profit_minor"))
                    .isEqualTo(way.get("gross_profit_minor").asLong());
            assertThat(way.get("items_total").asInt())
                    .isEqualTo(way.get("items").size());
        }
        JsonNode pens = ways.get(1).get("items").get(0);
        assertThat(pens.get("id").asString()).isEqualTo(pen.toString());
        assertThat(pens.get("qty").asString()).isEqualTo("15.000");

        // The filters of the page hold for it: one shop, and a day with nothing.
        JsonNode second = analysis("?branch_id=" + t.secondBranch(), OWNER);
        row(second.get("sold_as").get(0), "Retail", 0, 0, 0);
        row(second.get("sold_as").get(1), "Wholesale", 80, 1, 50);
        String before = AnalyticsData.today().minusDays(1).toString();
        assertThat(analysis("?from=" + before + "&to=" + before, OWNER).has("sold_as"))
                .isFalse();
    }

    @Test
    void profitIsLeftOutForACallerWhoMayNotSeeIt() {
        everyKind();
        String noProfit = SALES + ",retail.sale.all_sellers";
        JsonNode ways = analysis("", noProfit).get("sold_as");
        assertThat(ways).hasSize(2);
        JsonNode groups = summary("group_by=sold_as", noProfit).get("items");
        assertThat(groups).hasSize(2);
        for (JsonNode of : List.of(ways, groups)) {
            for (String fragment : List.of("profit", "margin", "cost")) {
                assertThat(AnalyticsData.hasKey(of, fragment)).as(fragment).isFalse();
            }
        }
    }

    // ---- All sales: whole sales, as its total counts them ------------------------------------

    @Test
    void allSalesSplitsTheSameWayAndAddsUpToItsOwnTotal() {
        JsonNode mixed = everyKind();
        // All sales never takes a return off its total, so neither does the split of it.
        takeBack(mixed, 0, "2");

        JsonNode answer = summary("group_by=sold_as", OWNER);
        assertThat(answer.get("available_levels").toString()).contains("sold_as");
        JsonNode ways = answer.get("items");
        assertThat(ways).hasSize(2);
        group(ways.get(0), "retail", "Retail", 490, 3, 350);
        group(ways.get(1), wholesale.toString(), "Wholesale", 1_265, 4, 755);
        assertThat(ways.get(1).get("voided_count").asLong()).isEqualTo(1);
        JsonNode paid = summary("group_by=method", OWNER).get("items");
        assertThat(sum(ways, "total_minor")).isEqualTo(sum(paid, "total_minor")).isEqualTo(1_755);
        assertThat(sum(ways, "profit_minor")).isEqualTo(sum(paid, "profit_minor"));

        // Opened, a row is its items, and the figure above them is the row's.
        String only = "&sold_as=" + wholesale;
        JsonNode items = summary("group_by=item" + only, OWNER).get("items");
        assertThat(items).hasSize(1);
        group(items.get(0), pen.toString(), "Test Product SA-PEN", 1_265, 4, 755);
        assertThat(items.get(0).get("quantity").asString()).isEqualTo("17");
        assertThat(sum(summary("group_by=method" + only, OWNER).get("items"), "total_minor"))
                .isEqualTo(1_265);
        JsonNode retail = summary("group_by=item&sold_as=retail", OWNER).get("items");
        assertThat(retail).hasSize(2);
        assertThat(sum(retail, "total_minor")).isEqualTo(490);
        assertThat(sum(summary("group_by=branch" + only, OWNER).get("items"), "total_minor"))
                .isEqualTo(1_265);

        assertThat(api.get("/sales/summary?group_by=item&sold_as=wholesale", OWNER)
                        .getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    /** The rows and the big amount (the level Paid by) take the same filters and keep one sum (review of #1819). */
    @Test
    void theRowsAddUpToTheTotalUnderEveryOtherFilter() {
        everyKind();
        ok(api.postKeyed(
                "/sales",
                Map.of(
                        "branch_id",
                        t.headOffice(),
                        "payment_method",
                        "mobile_money",
                        "buyer_name",
                        "Test Buyer",
                        "price_list_id",
                        wholesale,
                        "lines",
                        List.of(line(pen, "1"), line(book, "1"))),
                OWNER,
                "*",
                UUID.randomUUID().toString()));
        RetailTestSupport seller = new RetailTestSupport(http, t);
        sell(seller, SALES, t.headOffice(), wholesale, List.of(line(pen, "2"), line(book, "1")));

        String category =
                ok(api.get("/products/" + pen, ADMIN)).get("category_id").asString();
        List<String> filters = new java.util.ArrayList<>(List.of(
                "payment_method=mobile_money",
                "payment_method=cash",
                "buyer=Test%20Buyer",
                "branch_id=" + t.headOffice(),
                "category_id=" + category,
                "item_id=" + pen,
                "category_id=" + category + "&product_id=" + pen));
        for (JsonNode who : summary("group_by=seller", OWNER).get("items")) {
            filters.add("seller_id=" + who.get("key").asString());
        }
        for (String filter : filters) {
            JsonNode ways = summary("group_by=sold_as&" + filter, OWNER).get("items");
            JsonNode paid = summary("group_by=method&" + filter, OWNER).get("items");
            assertThat(sum(ways, "total_minor")).as(filter).isPositive().isEqualTo(sum(paid, "total_minor"));
            assertThat(sum(ways, "profit_minor")).as(filter).isEqualTo(sum(paid, "profit_minor"));
        }
    }

    @Test
    void aPackAtItsOwnPriceIsRetail() {
        makeWholesale();
        UUID roll = api.unit("sa-roll");
        ok(api.post(
                "/products/" + book + "/units",
                Map.of("unit_id", roll, "factor", "10", "purpose", "both", "sell_minor", 1_800),
                ADMIN));
        JsonNode sale = sell(api, OWNER, t.headOffice(), null, List.of(line(book, "1", "unit_id", roll)));
        assertThat(sale.get("total_minor").asLong()).isEqualTo(1_800);
        sell(api, OWNER, t.headOffice(), wholesale, List.of(line(pen, "1")));
        JsonNode ways = summary("group_by=sold_as", OWNER).get("items");
        group(ways.get(0), "retail", "Retail", 1_800, 1, 1_300);
        group(ways.get(1), wholesale.toString(), "Wholesale", 80, 1, 50);
    }

    @Test
    void aListRenamedAndSwitchedOffStillShowsItsOldSales() {
        everyKind();
        ok(api.call(
                HttpMethod.PATCH,
                "/price-lists/" + wholesale,
                Map.of("name", "Trade", "active", false),
                OWNER,
                "*",
                Map.of(
                        "If-Match",
                        api.get("/price-lists/" + wholesale, OWNER).getHeaders().getETag())));
        row(analysis("", OWNER).get("sold_as").get(1), "Trade", 1_265, 4, 755);
        group(summary("group_by=sold_as", OWNER).get("items").get(1), wholesale.toString(), "Trade", 1_265, 4, 755);
    }

    @Test
    void aBusinessThatSoldNothingAtAListSeesNoDifference() {
        sell(api, ADMIN, t.headOffice(), null, List.of(line(pen, "2")));
        assertThat(analysis("", OWNER).has("sold_as")).isFalse();
        // Not even offered before the first list; a list that sold nothing gives Retail alone.
        assertThat(summary("group_by=method", OWNER).get("available_levels").toString())
                .doesNotContain("sold_as");
        makeWholesale();
        assertThat(analysis("", OWNER).has("sold_as")).isFalse();
        JsonNode ways = summary("group_by=sold_as", OWNER).get("items");
        assertThat(ways).hasSize(1);
        assertThat(ways.get(0).get("key").asString()).isEqualTo("retail");
    }

    // ---- who may see what --------------------------------------------------------------------

    @Test
    void aSellerSeesTheirOwnSalesOnlyAndAnotherBusinessNothing() {
        everyKind();
        RetailTestSupport seller = new RetailTestSupport(http, t);
        sell(seller, SALES, t.headOffice(), wholesale, List.of(line(pen, "2")));
        sell(seller, SALES, t.headOffice(), null, List.of(line(book, "1")));
        JsonNode own = ok(seller.get("/sales/summary?group_by=sold_as", SALES)).get("items");
        assertThat(own).hasSize(2);
        assertThat(own.get(0).get("total_minor").asLong()).isEqualTo(200);
        assertThat(own.get(1).get("total_minor").asLong()).isEqualTo(160);
        assertThat(own.get(1).has("profit_minor")).isFalse();
        assertThat(sum(
                        ok(seller.get("/sales/summary?group_by=item&sold_as=" + wholesale, SALES))
                                .get("items"),
                        "total_minor"))
                .isEqualTo(160);
        // Everybody's sales are not theirs to read (ADR-055).
        assertThat(seller.get("/reports/sales-analysis", SALES).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);

        // Row security: another business finds nothing under this business's list.
        RetailTestSupport other = new RetailTestSupport(http, TestDatabase.tenant("retail-sold-as-b", false, true));
        assertThat(ok(other.get("/sales/summary?group_by=item&sold_as=" + wholesale, OWNER))
                        .get("items"))
                .isEmpty();
        assertThat(ok(other.get("/sales/summary?group_by=sold_as", OWNER)).get("items"))
                .isEmpty();
    }
}
