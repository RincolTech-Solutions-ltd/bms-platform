package com.rincoltech.bms.retail.sales;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.math.BigDecimal;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * All items on All sales (issue #1616): the summary at the item level alone ({@code group_by=item}) is one row per item across
 * every sale of the filters, and its rows add up to the same total and profit as the sales one by one (the receipt view) and
 * the Paid by level the big amount is read from, for the same shop, days, salesperson and way of paying. A voided sale counts
 * in none of them. Names and amounts are fabricated. Product A costs 1,500 and sells for 2,000; product B costs 100 and sells
 * for 300; product C costs 40 and sells for 50, and is sold by the half.
 */
class RetailSalesAllItemsIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport one;
    RetailTestSupport two;
    UUID a;
    UUID b;
    UUID c;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-all-items", false, true);
        one = new RetailTestSupport(http, t);
        two = new RetailTestSupport(http, t);
        RetailSalesGroupingChainIT.user(t, one.userId(), "Test Seller One", "active");
        RetailSalesGroupingChainIT.user(t, two.userId(), "Test Seller Two", "active");
        a = one.product("ALL-A", 1_500, 2_000);
        b = one.product("ALL-B", 100, 300);
        c = one.product("ALL-C", 40, 50);
        for (UUID branch : List.of(t.headOffice(), t.secondBranch())) {
            one.stockUp(branch, a, "300");
            one.stockUp(branch, b, "300");
            one.stockUp(branch, c, "300");
        }
        sale(one, t.headOffice(), "cash", "2026-10-19", List.of(line(a, "2"), line(b, "1"), line(c, "1.5")));
        sale(two, t.headOffice(), "mobile_money", "2026-10-19", List.of(line(a, "1"), line(b, "4")));
        sale(one, t.secondBranch(), "cash", "2026-10-18", List.of(line(b, "3"), line(c, "2")));
        sale(two, t.secondBranch(), "credit", "2026-10-20", List.of(line(a, "1"), line(c, "0.5")));
        sale(one, t.headOffice(), "bank", "2026-09-30", List.of(line(a, "3")));
        UUID voided = RetailTestSupport.id(sale(one, t.headOffice(), "cash", "2026-10-19", List.of(line(a, "5"))));
        ResponseEntity<JsonNode> v = one.post("/sales/" + voided + "/void", Map.of("reason", "Test wrong item"), ADMIN);
        assertThat(v.getStatusCode()).as("%s", v.getBody()).isEqualTo(HttpStatus.OK);
    }

    static Map<String, Object> line(UUID product, String qty) {
        return Map.of("product_id", product, "qty", qty);
    }

    ResponseEntity<JsonNode> sale(
            RetailTestSupport as, UUID branch, String method, String date, List<Map<String, Object>> lines) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", branch);
        body.put("payment_method", method);
        body.put("sale_date", date);
        if (method.equals("credit")) {
            body.put("buyer_name", "Test Buyer 01");
        }
        body.put("lines", lines);
        ResponseEntity<JsonNode> r =
                as.postKeyed("/sales", body, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return r;
    }

    JsonNode get(String path) {
        ResponseEntity<JsonNode> r = one.get(path, ADMIN);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    /** What the three views say for one set of filters: the item rows, the Paid by groups and the sales one by one. */
    record Figures(
            long itemsTotal,
            long itemsProfit,
            Map<String, BigDecimal> itemsQty,
            long paidTotal,
            long paidProfit,
            long paidCount,
            long receiptsCount,
            long receiptsTotal,
            long receiptsProfit,
            Map<String, BigDecimal> receiptsQty) {}

    Figures figures(String filters) {
        String and = filters.isEmpty() ? "" : "&" + filters;
        JsonNode items = get("/sales/summary?group_by=item" + and);
        assertThat(items.get("has_more").asBoolean()).isFalse();
        long itemsTotal = 0;
        long itemsProfit = 0;
        Map<String, BigDecimal> itemsQty = new HashMap<>();
        for (JsonNode g : items.get("items")) {
            itemsTotal += g.get("total_minor").asLong();
            itemsProfit += g.get("profit_minor").asLong();
            itemsQty.put(
                    g.get("key").asString(), new BigDecimal(g.get("quantity").asString()));
        }
        JsonNode paid = get("/sales/summary?group_by=method" + and);
        long paidTotal = 0;
        long paidProfit = 0;
        long count = 0;
        for (JsonNode g : paid.get("items")) {
            paidTotal += g.get("total_minor").asLong();
            paidProfit += g.get("profit_minor").asLong();
            count += g.get("sales_count").asLong();
        }
        JsonNode receipts = get("/sales?limit=100&status=completed" + and);
        assertThat(receipts.path("next_cursor").isMissingNode()
                        || receipts.get("next_cursor").isNull())
                .isTrue();
        long receiptsTotal = 0;
        long receiptsProfit = 0;
        Map<String, BigDecimal> receiptsQty = new HashMap<>();
        for (JsonNode s : receipts.get("items")) {
            receiptsTotal += s.get("total_minor").asLong();
            receiptsProfit += s.get("profit_minor").asLong();
            for (JsonNode l : s.get("lines")) {
                receiptsQty.merge(
                        l.get("product_id").asString(),
                        new BigDecimal(l.get("qty").asString()),
                        BigDecimal::add);
            }
        }
        return new Figures(
                itemsTotal,
                itemsProfit,
                itemsQty,
                paidTotal,
                paidProfit,
                count,
                receipts.get("items").size(),
                receiptsTotal,
                receiptsProfit,
                receiptsQty);
    }

    static void sameEverywhere(Figures f, String filters) {
        assertThat(f.itemsTotal())
                .as("the item rows make the total, %s", filters)
                .isEqualTo(f.paidTotal());
        assertThat(f.receiptsTotal())
                .as("the receipts make the same total, %s", filters)
                .isEqualTo(f.paidTotal());
        assertThat(f.itemsProfit())
                .as("the item rows make the profit, %s", filters)
                .isEqualTo(f.paidProfit());
        assertThat(f.receiptsProfit())
                .as("the receipts make the same profit, %s", filters)
                .isEqualTo(f.paidProfit());
        assertThat(f.receiptsCount())
                .as("as many receipts as the count, %s", filters)
                .isEqualTo(f.paidCount());
        assertThat(f.itemsQty().keySet())
                .as("one row per item sold, %s", filters)
                .isEqualTo(f.receiptsQty().keySet());
        f.itemsQty()
                .forEach((item, qty) -> assertThat(qty)
                        .as("the quantity of %s, %s", item, filters)
                        .isEqualByComparingTo(f.receiptsQty().get(item)));
    }

    @Test
    void oneRowPerItemAcrossEverySaleOfTheDays() {
        JsonNode items = get("/sales/summary?group_by=item&from=2026-10-01&to=2026-10-31");
        assertThat(items.get("group_by").asString()).isEqualTo("item");
        assertThat(items.has("next_level")).isFalse();
        assertThat(items.get("items")).hasSize(3);
        JsonNode first = items.get("items").get(0);
        assertThat(first.get("key").asString())
                .as("the item that took most first")
                .isEqualTo(a.toString());
        assertThat(first.get("label").asString()).isEqualTo("Test Product ALL-A");
        assertThat(new BigDecimal(first.get("quantity").asString())).isEqualByComparingTo("4");
        assertThat(first.get("total_minor").asLong()).isEqualTo(8_000);
        assertThat(first.get("profit_minor").asLong()).isEqualTo(2_000);
        assertThat(first.get("sales_count").asLong())
                .as("the sales that have a line of it")
                .isEqualTo(3);
        JsonNode half = RetailSalesGroupingChainIT.only(items, c.toString());
        assertThat(new BigDecimal(half.get("quantity").asString())).isEqualByComparingTo("4");
        assertThat(half.get("total_minor").asLong()).isEqualTo(200);
        assertThat(half.get("profit_minor").asLong()).isEqualTo(40);
        sameEverywhere(figures("from=2026-10-01&to=2026-10-31"), "October");
    }

    @Test
    void theRowsAddUpToTheReceiptsForEveryShopDaysSalespersonAndWayOfPaying() {
        String hq = "branch_id=" + t.headOffice();
        String second = "branch_id=" + t.secondBranch();
        String october = "from=2026-10-01&to=2026-10-31";
        for (String filters : List.of(
                "",
                october,
                "from=2026-10-19&to=2026-10-19",
                hq,
                second,
                hq + "&" + october,
                "seller_id=" + one.userId(),
                "seller_id=" + two.userId(),
                second + "&seller_id=" + two.userId(),
                "payment_method=cash",
                "payment_method=credit&" + october,
                hq + "&seller_id=" + one.userId() + "&from=2026-10-19&to=2026-10-19",
                "seller_id=" + two.userId() + "&from=2026-09-01&to=2026-09-30",
                // Review of #1617: the buyer search is a filter of sales, the same for the items and the receipts.
                "buyer=Test+Buyer+01",
                "buyer=Test+Buyer+01&" + october,
                "buyer=Nobody+Like+This")) {
            sameEverywhere(figures(filters), filters.isEmpty() ? "no filter" : filters);
        }
        Figures seller = figures("seller_id=" + two.userId());
        assertThat(seller.paidTotal()).as("Test Seller Two's sales alone").isEqualTo(2_000 + 1_200 + 2_000 + 25);
    }

    /**
     * Review of #1617: an item filter keeps that item's own lines over lines, while the receipts and the Paid by total keep
     * the whole sales that hold it. The two would not add up, so All items sends no item filter (the screen hides it); the
     * item's row in the unfiltered list is what the filter would have shown.
     */
    @Test
    void anItemFilterIsLeftOutOfAllItemsBecauseItKeepsOnlyThatItemsLines() {
        String october = "from=2026-10-01&to=2026-10-31";
        JsonNode filtered = get("/sales/summary?group_by=item&" + october + "&product_id=" + a);
        assertThat(filtered.get("items")).hasSize(1);
        JsonNode only = filtered.get("items").get(0);
        assertThat(only.get("total_minor").asLong()).isEqualTo(8_000);
        Figures whole = figures(october + "&product_id=" + a);
        assertThat(whole.paidTotal())
                .as("the sales that hold A, with their other items")
                .isEqualTo(8_000 + 300 + 75 + 1_200 + 25);
        assertThat(only.get("total_minor").asLong()).isLessThan(whole.paidTotal());
        JsonNode unfiltered = get("/sales/summary?group_by=item&" + october);
        assertThat(RetailSalesGroupingChainIT.only(unfiltered, a.toString())
                        .get("total_minor")
                        .asLong())
                .as("the row of A in All items is the filter's answer")
                .isEqualTo(only.get("total_minor").asLong());
    }
}
