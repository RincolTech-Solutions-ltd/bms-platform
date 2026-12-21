package com.rincoltech.bms.retail.stock;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static com.rincoltech.bms.retail.RetailTestSupport.SALES;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.util.ArrayList;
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
 * Issue #1289 (ADR-203): the low stock badge counts only items that are selling. At head office, against the business's low
 * stock level of 10: SELL-A sold this week and is at 4 (low and selling, counted); SELL-B was stocked and never sold (not
 * counted, listed as not selling); SELL-C is at 4 and last sold 40 days ago (not counted in a 30 day window, counted in a 60
 * day one); SELL-D sold and holds 49 (not low). Every item was added 60 days ago, so each has had a whole window to sell.
 * Fabricated items and quantities.
 */
class RetailLowStockSellingIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("lowselling", false, true);
        api = new RetailTestSupport(http, t);
    }

    /** An item added 60 days ago and stocked at head office. */
    UUID item(String code, String stock) {
        UUID id = api.product(code, 600, 1_000);
        api.stockUp(t.headOffice(), id, stock);
        TestDatabase.owner()
                .sql("UPDATE retail_products SET created_at = now() - interval '60 days' WHERE id = ?")
                .param(id)
                .update();
        return id;
    }

    void sell(UUID product, String qty) {
        ResponseEntity<JsonNode> sold = api.sell(t.headOffice(), "cash", product, qty);
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    /** Moves every sale of the item 40 days back, as if it last sold then. */
    void soldLongAgo(UUID product) {
        TestDatabase.owner()
                .sql("DO $$ BEGIN PERFORM set_config('bms.allow_mutation', 'on', true);"
                        + " UPDATE retail_sales s SET sale_date = current_date - 40 WHERE s.tenant_id = '"
                        + t.tenantId()
                        + "' AND EXISTS (SELECT 1 FROM retail_sale_lines l WHERE l.sale_id = s.id AND l.product_id = '"
                        + product + "'); END $$")
                .update();
    }

    JsonNode get(String path, String permissions) {
        ResponseEntity<JsonNode> r = api.get(path, permissions);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    static List<String> codes(JsonNode page) {
        List<String> codes = new ArrayList<>();
        page.get("items").forEach(i -> codes.add(i.get("code").asString()));
        return codes;
    }

    int badge() {
        return get("/reports/home?branch_id=" + t.headOffice(), ADMIN)
                .get("low_stock")
                .asInt();
    }

    @Test
    void frRet139TheBadgeAndLowStockCountOnlyItemsThatSoldAtTheBranchInTheWindow() {
        UUID a = item("SELL-A", "6");
        sell(a, "2");
        item("SELL-B", "3");
        UUID c = item("SELL-C", "5");
        sell(c, "1");
        soldLongAgo(c);
        UUID d = item("SELL-D", "50");
        sell(d, "1");
        UUID e = item("SELL-E", "1");
        sell(e, "1");
        soldLongAgo(e);

        assertThat(badge()).isEqualTo(1);
        assertThat(get("/reports/home", ADMIN).get("low_stock").asInt()).isEqualTo(1);
        assertThat(codes(get("/stock?branch_id=" + t.headOffice() + "&stock_level=low", ADMIN)))
                .containsExactly("SELL-A");
        assertThat(codes(get("/stock/all-branches?stock_level=low", ADMIN))).containsExactly("SELL-A");
        JsonNode dashboard = get("/reports/dashboard", ADMIN);
        assertThat(dashboard.get("stock").get("low_stock").asInt()).isEqualTo(1);
        for (JsonNode s : dashboard.get("shops")) {
            if (s.get("branch_id").asString().equals(t.headOffice().toString())) {
                assertThat(s.get("low_stock").asInt()).isEqualTo(1);
            }
        }
        // Out is out whether it sells or not: SELL-E is empty and quiet, out but not low.
        assertThat(codes(get("/stock?branch_id=" + t.headOffice() + "&stock_level=out", ADMIN)))
                .containsExactly("SELL-E");

        // A 60 day window reaches SELL-C's and SELL-E's sale of 40 days ago.
        RetailTestSupport.sellingDays(t, 60);
        assertThat(badge()).isEqualTo(3);
        // The rule off: every item at or below its level counts, as before the rule.
        RetailTestSupport.sellingRuleOff(t);
        assertThat(badge()).isEqualTo(4);
        assertThat(codes(get("/stock?branch_id=" + t.headOffice() + "&stock_level=low", ADMIN)))
                .containsExactlyInAnyOrder("SELL-A", "SELL-B", "SELL-C", "SELL-E");
    }

    @Test
    void frRet139TheWindowIsASettingFrom0To365() {
        ResponseEntity<JsonNode> read = api.get("/settings/capabilities", "core.settings.manage");
        assertThat(read.getBody().get("low_stock_selling_days").asInt()).isEqualTo(30);
        ResponseEntity<JsonNode> saved = api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("low_stock_selling_days", 14),
                "core.settings.manage",
                "*",
                Map.of("If-Match", read.getHeaders().getETag()));
        assertThat(saved.getStatusCode()).as("%s", saved.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(saved.getBody().get("low_stock_selling_days").asInt()).isEqualTo(14);
        ResponseEntity<JsonNode> refused = api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("low_stock_selling_days", 366),
                "core.settings.manage",
                "*",
                Map.of("If-Match", saved.getHeaders().getETag()));
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    @Test
    void frRet140NotSellingLatelyListsQuietItemsWithTheirStockAndAHideLastsUntilTheItemSells() {
        UUID a = item("SELL-A", "6");
        sell(a, "2");
        UUID b = item("SELL-B", "3");
        UUID c = item("SELL-C", "5");
        sell(c, "1");
        soldLongAgo(c);
        // Added today: it has not had a whole window to sell, so it is not "not selling" yet.
        UUID fresh = api.product("SELL-NEW", 600, 1_000);
        api.stockUp(t.headOffice(), fresh, "2");

        JsonNode list = get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN);
        assertThat(list.get("window_days").asInt()).isEqualTo(30);
        assertThat(list.get("can_hide").asBoolean()).isTrue();
        // The most stock first.
        assertThat(codes(list)).containsExactly("SELL-C", "SELL-B");
        JsonNode first = list.get("items").get(0);
        assertThat(first.get("qty").asString()).isEqualTo("4.000");
        assertThat(first.has("last_sold_on")).isTrue();
        assertThat(list.get("items").get(1).has("last_sold_on")).isFalse();
        assertThat(list.get("items").get(1).get("product_version").asInt()).isPositive();

        // A seller reads the list but may not hide.
        assertThat(get("/stock/not-selling?branch_id=" + t.headOffice(), SALES)
                        .get("can_hide")
                        .asBoolean())
                .isFalse();
        Map<String, Object> hide = Map.of("branch_id", t.headOffice(), "product_id", b);
        assertThat(api.call(HttpMethod.POST, "/stock/not-selling/hide", hide, SALES, "*", Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<JsonNode> hidden =
                api.call(HttpMethod.POST, "/stock/not-selling/hide", hide, ADMIN, "*", Map.of());
        assertThat(hidden.getStatusCode()).as("%s", hidden.getBody()).isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(codes(get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN)))
                .containsExactly("SELL-C");

        // It sells after the hide, then goes quiet again: it is back on the list. The hide was 45 days ago, so the
        // sale of 40 days ago is a new sale since it, not a backdated one (issue #1301).
        hiddenDaysAgo(b, 45);
        sell(b, "1");
        soldLongAgo(b);
        assertThat(codes(get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN)))
                .containsExactly("SELL-C", "SELL-B");
    }

    @Test
    void frRet141SuggestedMinimumsAreAboutAWeekOfSalesAndNeverReplaceTheOwnersOwn() {
        UUID x = item("SUG-X", "100");
        sell(x, "30");
        UUID y = item("SUG-Y", "10");
        sell(y, "1");
        UUID z = item("SUG-Z", "20");
        sell(z, "9");
        item("SUG-QUIET", "5");

        JsonNode s = get("/stock/minimum-suggestions?branch_id=" + t.headOffice(), ADMIN);
        assertThat(s.get("window_days").asInt()).isEqualTo(30);
        Map<String, String> suggested = suggested(s);
        // 30 in 30 days is 7 a week; 1 is under one a week, so 1; 9 is 2.1 a week, rounded up to 3. A quiet item gets
        // none.
        assertThat(suggested)
                .containsExactly(Map.entry("SUG-X", "7.000"), Map.entry("SUG-Z", "3.000"), Map.entry("SUG-Y", "1.000"));

        // The owner sets SUG-Z's level for every branch: it is his, so it is not suggested and not replaced.
        ResponseEntity<JsonNode> own = api.call(
                HttpMethod.PUT, "/products/" + z + "/stock-minimum", Map.of("min_qty", "5"), ADMIN, "*", Map.of());
        assertThat(own.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(suggested(get("/stock/minimum-suggestions?branch_id=" + t.headOffice(), ADMIN)))
                .doesNotContainKey("SUG-Z");

        JsonNode result = accept(Map.of(x.toString(), "7", z.toString(), "9"));
        assertThat(result.get("saved").asInt()).isEqualTo(1);
        assertThat(result.get("skipped").asInt()).isEqualTo(1);
        JsonNode xLevel = get("/products/" + x + "/stock-minimum", ADMIN);
        assertThat(branchLevel(xLevel)).isEqualTo("7.000");
        JsonNode zLevel = get("/products/" + z + "/stock-minimum", ADMIN);
        assertThat(zLevel.get("min_qty").asString()).isEqualTo("5.000");
        assertThat(branchLevel(zLevel)).isNull();
        // Accepted, it matches its suggestion, so it is not offered again.
        assertThat(suggested(get("/stock/minimum-suggestions?branch_id=" + t.headOffice(), ADMIN)))
                .doesNotContainKey("SUG-X");

        // The owner saves the same number himself: it becomes his own, and a later suggestion leaves it alone.
        ResponseEntity<JsonNode> mine = api.call(
                HttpMethod.PUT,
                "/products/" + x + "/stock-minimum/branches/" + t.headOffice(),
                Map.of("min_qty", "7"),
                ADMIN,
                "*",
                Map.of());
        assertThat(mine.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(accept(Map.of(x.toString(), "8")).get("skipped").asInt()).isEqualTo(1);
        assertThat(branchLevel(get("/products/" + x + "/stock-minimum", ADMIN))).isEqualTo("7.000");

        // A seller may read the suggestions but not accept them.
        assertThat(get("/stock/minimum-suggestions?branch_id=" + t.headOffice(), SALES)
                        .get("can_set")
                        .asBoolean())
                .isFalse();
        Map<String, Object> body =
                Map.of("branch_id", t.headOffice(), "items", List.of(Map.of("product_id", y, "min_qty", "1")));
        assertThat(api.call(HttpMethod.POST, "/stock/minimum-suggestions/accept", body, SALES, "*", Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void theListsAndTheAcceptStayInsideTheirOwnBusiness() {
        UUID b = item("SELL-B", "3");
        UUID x = item("SUG-X", "100");
        sell(x, "30");

        TestDatabase.Fixture other = TestDatabase.tenant("lowselling-other", false, true);
        RetailTestSupport them = new RetailTestSupport(http, other);
        // Their own head office: nothing of ours is listed or suggested there.
        ResponseEntity<JsonNode> quiet = them.get("/stock/not-selling?branch_id=" + other.headOffice(), ADMIN);
        assertThat(quiet.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(quiet.getBody().get("items").size()).isZero();
        ResponseEntity<JsonNode> sug = them.get("/stock/minimum-suggestions?branch_id=" + other.headOffice(), ADMIN);
        assertThat(sug.getBody().get("items").size()).isZero();
        // Our branch is not a branch of theirs.
        assertThat(them.get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        // Our item, accepted at their branch, is unknown to them: skipped, and our item keeps no level.
        Map<String, Object> body =
                Map.of("branch_id", other.headOffice(), "items", List.of(Map.of("product_id", x, "min_qty", "7")));
        ResponseEntity<JsonNode> accepted =
                them.call(HttpMethod.POST, "/stock/minimum-suggestions/accept", body, ADMIN, "*", Map.of());
        assertThat(accepted.getStatusCode()).as("%s", accepted.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(accepted.getBody().get("saved").asInt()).isZero();
        assertThat(branchLevel(get("/products/" + x + "/stock-minimum", ADMIN))).isNull();
        // Hiding our item from their branch finds no such item.
        Map<String, Object> hide = Map.of("branch_id", other.headOffice(), "product_id", b);
        assertThat(them.call(HttpMethod.POST, "/stock/not-selling/hide", hide, ADMIN, "*", Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(codes(get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN)))
                .contains("SELL-B");
    }

    /** Moves every sale of the item at {@code branch} to {@code days} business days back. */
    void soldDaysAgo(UUID product, int days) {
        java.time.LocalDate day = java.time.LocalDate.now(com.rincoltech.bms.kernel.BusinessClock.DEFAULT_ZONE)
                .minusDays(days);
        TestDatabase.owner()
                .sql("DO $$ BEGIN PERFORM set_config('bms.allow_mutation', 'on', true);"
                        + " UPDATE retail_sales s SET sale_date = DATE '" + day + "' WHERE s.tenant_id = '"
                        + t.tenantId() + "' AND EXISTS (SELECT 1 FROM retail_sale_lines l WHERE l.sale_id = s.id"
                        + " AND l.product_id = '" + product + "'); END $$")
                .update();
    }

    @Test
    void frRet139TheWindowEdgesAreItsFirstBusinessDayInAndTheDayBeforeOut() {
        // A 30 day window, today its last day: the first day is 29 days back.
        UUID first = item("EDGE-IN", "6");
        sell(first, "1");
        soldDaysAgo(first, 29);
        UUID before = item("EDGE-OUT", "6");
        sell(before, "1");
        soldDaysAgo(before, 30);
        assertThat(codes(get("/stock?branch_id=" + t.headOffice() + "&stock_level=low", ADMIN)))
                .containsExactly("EDGE-IN");
        assertThat(codes(get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN)))
                .containsExactly("EDGE-OUT");
    }

    @Test
    void frRet139ASaleAtAnotherShopOrAVoidedSaleIsNoSaleHere() {
        UUID there = item("ELSE-1", "5");
        api.stockUp(t.secondBranch(), there, "5");
        sell2(there);
        UUID voided = item("VOID-1", "5");
        ResponseEntity<JsonNode> sale = api.sell(t.headOffice(), "cash", voided, "1");
        assertThat(sale.getStatusCode()).as("%s", sale.getBody()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> undone =
                api.post("/sales/" + RetailTestSupport.id(sale) + "/void", Map.of("reason", "Test wrong item"), ADMIN);
        assertThat(undone.getStatusCode().is2xxSuccessful())
                .as("%s", undone.getBody())
                .isTrue();

        assertThat(badge()).isZero();
        assertThat(get("/reports/home?branch_id=" + t.secondBranch(), ADMIN)
                        .get("low_stock")
                        .asInt())
                .isEqualTo(1);
        JsonNode quiet = get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN);
        assertThat(codes(quiet)).containsExactlyInAnyOrder("ELSE-1", "VOID-1");
        // Retire would switch the item off at every shop, so the list says where it still sells.
        for (JsonNode i : quiet.get("items")) {
            if (i.get("code").asString().equals("ELSE-1")) {
                assertThat(i.get("sells_at")).hasSize(1);
            } else {
                assertThat(i.get("sells_at")).isEmpty();
            }
        }
    }

    void sell2(UUID product) {
        ResponseEntity<JsonNode> sold = api.sell(t.secondBranch(), "cash", product, "1");
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    @Test
    void frRet139TheStockSummaryCountsOnlySellingItemsWithTheRuleOn() {
        UUID a = item("SUM-A", "6");
        sell(a, "1");
        item("SUM-B", "3");
        JsonNode summary =
                get("/stock/summary?group_by=branch&stock_level=low", ADMIN).get("items");
        assertThat(summary).hasSize(1);
        assertThat(summary.get(0).get("items_count").asLong()).isEqualTo(1);
    }

    @Test
    void frRet139EachSizeIsJudgedOnItsOwn() {
        UUID category = api.category("Test Category Sizes");
        UUID unit = api.unit("u-sizes");
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("name", "Test Sized Shirt");
        body.put("category_id", category);
        body.put("unit_id", unit);
        body.put("cost_minor", 2_000);
        body.put("sell_minor", 4_000);
        body.put("variants", List.of(Map.of("size", "S"), Map.of("size", "M")));
        body.put("packs", List.of());
        ResponseEntity<JsonNode> made = api.post("/product-families", body, ADMIN);
        assertThat(made.getStatusCode()).as("%s", made.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID small =
                UUID.fromString(made.getBody().get("variants").get(0).get("id").asString());
        UUID medium =
                UUID.fromString(made.getBody().get("variants").get(1).get("id").asString());
        for (UUID size : List.of(small, medium)) {
            api.stockUp(t.headOffice(), size, "4");
            TestDatabase.owner()
                    .sql("UPDATE retail_products SET created_at = now() - interval '60 days' WHERE id = ?")
                    .param(size)
                    .update();
        }
        sell(small, "1");
        assertThat(badge()).isEqualTo(1);
        List<String> low = new ArrayList<>();
        get("/stock?branch_id=" + t.headOffice() + "&stock_level=low", ADMIN)
                .get("items")
                .forEach(i -> low.add(i.get("product_id").asString()));
        assertThat(low).containsExactly(small.toString());
        List<String> quiet = new ArrayList<>();
        get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN)
                .get("items")
                .forEach(i -> quiet.add(i.get("product_id").asString()));
        assertThat(quiet).containsExactly(medium.toString());
    }

    @Test
    void frRet140AHiddenItemIsListedUnderShowHiddenAndUnhideBringsItBack() {
        UUID b = item("HID-1", "3");
        Map<String, Object> hide = Map.of("branch_id", t.headOffice(), "product_id", b);
        assertThat(api.call(HttpMethod.POST, "/stock/not-selling/hide", hide, ADMIN, "*", Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(codes(get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN)))
                .isEmpty();
        JsonNode hidden = get("/stock/not-selling?branch_id=" + t.headOffice() + "&hidden=true", ADMIN);
        assertThat(codes(hidden)).containsExactly("HID-1");
        assertThat(hidden.get("items").get(0).get("hidden").asBoolean()).isTrue();
        assertThat(api.call(HttpMethod.POST, "/stock/not-selling/unhide", hide, SALES, "*", Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(api.call(HttpMethod.POST, "/stock/not-selling/unhide", hide, ADMIN, "*", Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NO_CONTENT);
        assertThat(codes(get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN)))
                .containsExactly("HID-1");
        assertThat(codes(get("/stock/not-selling?branch_id=" + t.headOffice() + "&hidden=true", ADMIN)))
                .isEmpty();
        // Nothing hidden: unhide finds nothing.
        assertThat(api.call(HttpMethod.POST, "/stock/not-selling/unhide", hide, ADMIN, "*", Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
    }

    /** A level written as an import writes it: no user, no audit entry, so not the owner's (review of #1300). */
    void importedLevel(UUID product, UUID branch, String qty) {
        TestDatabase.owner()
                .sql("INSERT INTO retail_stock_minimums (id, tenant_id, product_id, branch_id, min_qty)"
                        + " VALUES (gen_random_uuid(), ?, ?, ?, CAST(? AS numeric))")
                .params(t.tenantId(), product, branch, qty)
                .update();
    }

    @Test
    void frRet141AnImportedMinimumGetsASuggestionAndAcceptReplacesIt() {
        UUID x = item("IMP-X", "100");
        sell(x, "30");
        importedLevel(x, null, "2");
        Map<String, String> offered = suggested(get("/stock/minimum-suggestions?branch_id=" + t.headOffice(), ADMIN));
        assertThat(offered).containsEntry("IMP-X", "7.000");
        assertThat(accept(Map.of(x.toString(), "7")).get("saved").asInt()).isEqualTo(1);
        assertThat(branchLevel(get("/products/" + x + "/stock-minimum", ADMIN))).isEqualTo("7.000");
    }

    @Test
    void frRet141ABranchsImportedLevelUnderTheOwnersLevelForEveryBranchMayBeReplacedTheOwnersNever() {
        UUID x = item("TWO-X", "100");
        sell(x, "30");
        ResponseEntity<JsonNode> own = api.call(
                HttpMethod.PUT, "/products/" + x + "/stock-minimum", Map.of("min_qty", "5"), ADMIN, "*", Map.of());
        assertThat(own.getStatusCode()).isEqualTo(HttpStatus.OK);
        // The owner's level for every branch applies here: no suggestion.
        assertThat(suggested(get("/stock/minimum-suggestions?branch_id=" + t.headOffice(), ADMIN)))
                .doesNotContainKey("TWO-X");
        // An imported level of this branch applies here instead: it may be replaced, and the owner's stays.
        importedLevel(x, t.headOffice(), "2");
        assertThat(suggested(get("/stock/minimum-suggestions?branch_id=" + t.headOffice(), ADMIN)))
                .containsEntry("TWO-X", "7.000");
        assertThat(accept(Map.of(x.toString(), "7")).get("saved").asInt()).isEqualTo(1);
        JsonNode level = get("/products/" + x + "/stock-minimum", ADMIN);
        assertThat(branchLevel(level)).isEqualTo("7.000");
        assertThat(level.get("min_qty").asString()).isEqualTo("5.000");
    }

    JsonNode accept(Map<String, String> minimums) {
        List<Map<String, Object>> items = new ArrayList<>();
        minimums.forEach((product, qty) -> items.add(Map.of("product_id", product, "min_qty", qty)));
        Map<String, Object> body = Map.of("branch_id", t.headOffice(), "items", items);
        ResponseEntity<JsonNode> r =
                api.call(HttpMethod.POST, "/stock/minimum-suggestions/accept", body, ADMIN, "*", Map.of());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    static Map<String, String> suggested(JsonNode s) {
        Map<String, String> out = new LinkedHashMap<>();
        s.get("items")
                .forEach(i -> out.put(
                        i.get("code").asString(), i.get("suggested_min_qty").asString()));
        return out;
    }

    /** Head office's own level in a stock-minimum view, or null when it follows the level for every branch. */
    String branchLevel(JsonNode view) {
        for (JsonNode b : view.get("branches")) {
            if (b.get("branch_id").asString().equals(t.headOffice().toString())) {
                return b.has("min_qty") ? b.get("min_qty").asString() : null;
            }
        }
        return null;
    }

    static final String RETURNER = ADMIN + ",retail.sale.return,retail.cashbook.read";

    /** Brings {@code qty} of the one line of {@code sale} back onto the shelf, refunded in cash. */
    void returned(ResponseEntity<JsonNode> sale, String qty) {
        returnsOn();
        UUID id = RetailTestSupport.id(sale);
        String line = get("/sales/" + id, ADMIN).get("lines").get(0).get("id").asString();
        Map<String, Object> back = new LinkedHashMap<>(
                Map.of("sale_line_id", line, "qty", qty, "reason", "defective", "disposition", "restock"));
        ResponseEntity<JsonNode> r = api.postKeyed(
                "/sales/" + id + "/returns",
                Map.of("refund_method", "cash", "lines", List.of(back)),
                RETURNER,
                "*",
                UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    /** Switches customer returns on for the business; they are off until a business asks for them. */
    void returnsOn() {
        ResponseEntity<JsonNode> read = api.get("/settings/capabilities", "core.settings.manage");
        if (read.getBody().path("returns").asBoolean(false)) return;
        ResponseEntity<JsonNode> saved = api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("returns", true),
                "core.settings.manage",
                "*",
                Map.of("If-Match", read.getHeaders().getETag()));
        assertThat(saved.getStatusCode()).as("%s", saved.getBody()).isEqualTo(HttpStatus.OK);
    }

    ResponseEntity<JsonNode> sale(UUID product, String qty) {
        ResponseEntity<JsonNode> sold = api.sell(t.headOffice(), "cash", product, qty);
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);
        return sold;
    }

    /** Moves the hide of the item at head office {@code days} days back. */
    void hiddenDaysAgo(UUID product, int days) {
        TestDatabase.owner()
                .sql("UPDATE retail_stock_quiet_hides SET hidden_at = now() - make_interval(days => ?)"
                        + " WHERE tenant_id = ? AND branch_id = ? AND product_id = ?")
                .param(days)
                .param(t.tenantId())
                .param(t.headOffice())
                .param(product)
                .update();
    }

    @Test
    void frRet139ASaleReturnedInFullIsNoSaleAndOnePartlyReturnedStillIs() {
        UUID full = item("RET-FULL", "6");
        returned(sale(full, "2"), "2");
        UUID part = item("RET-PART", "6");
        returned(sale(part, "2"), "1");

        // Both are at or below the level of 10; only the one that still sold counts in the badge and the Low filter.
        assertThat(badge()).isEqualTo(1);
        assertThat(codes(get("/stock?branch_id=" + t.headOffice() + "&stock_level=low", ADMIN)))
                .containsExactly("RET-PART");
        assertThat(codes(get("/stock/all-branches?stock_level=low", ADMIN))).containsExactly("RET-PART");
        // The Not selling list reads a sale the same way: the one returned in full did not sell.
        assertThat(codes(get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN)))
                .containsExactly("RET-FULL");
    }

    @Test
    void frRet141SuggestedMinimumsNetReturns() {
        UUID net = item("RET-NET", "100");
        returned(sale(net, "30"), "9");
        UUID gone = item("RET-GONE", "100");
        returned(sale(gone, "5"), "5");
        // 30 sold less 9 back is 21 in 30 days: 4.9 a week, rounded up to 5 (30 would have been 7).
        // All 5 back: no suggestion.
        assertThat(suggested(get("/stock/minimum-suggestions?branch_id=" + t.headOffice(), ADMIN)))
                .containsExactly(Map.entry("RET-NET", "5.000"));
    }

    /** Sets the item's created_at to {@code time} on {@code day}, in the business's time zone. */
    void addedAt(UUID product, java.time.LocalDate day, String time) {
        TestDatabase.owner()
                .sql("UPDATE retail_products SET created_at = (CAST(? AS date) + CAST(? AS time)) AT TIME ZONE ?"
                        + " WHERE id = ?")
                .param(java.sql.Date.valueOf(day))
                .param(time)
                .param(com.rincoltech.bms.kernel.BusinessClock.DEFAULT_ZONE.getId())
                .param(product)
                .update();
    }

    @Test
    void frRet140AnItemAddedOnTheWindowsFirstBusinessDayHasNotHadAWholeWindowEvenIfItWasTheDayBeforeInUtc() {
        // A 30 day window, today its last day: its first business day is 29 days back.
        java.time.LocalDate first = java.time.LocalDate.now(com.rincoltech.bms.kernel.BusinessClock.DEFAULT_ZONE)
                .minusDays(29);
        UUID before = item("TZ-BEFORE", "3");
        addedAt(before, first.minusDays(1), "23:30");
        UUID early = item("TZ-EARLY", "3");
        // 00:30 on the first day at the shop is still the day before in UTC (the business is ahead of UTC): judged by
        // the business day it was added inside the window, so it is not listed yet.
        addedAt(early, first, "00:30");
        assertThat(codes(get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN)))
                .containsExactly("TZ-BEFORE");
    }

    @Test
    void frRet140ABackdatedSaleRecordedAfterAHideLeavesTheHideStanding() {
        UUID b = item("BACK-1", "3");
        Map<String, Object> hide = Map.of("branch_id", t.headOffice(), "product_id", b);
        assertThat(api.call(HttpMethod.POST, "/stock/not-selling/hide", hide, ADMIN, "*", Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.NO_CONTENT);
        // An offline sale synced (or a sale edited) after the hide, dated 40 days back, before the hide:
        // not a new sale.
        sell(b, "1");
        soldLongAgo(b);
        assertThat(codes(get("/stock/not-selling?branch_id=" + t.headOffice(), ADMIN)))
                .doesNotContain("BACK-1");
        assertThat(codes(get("/stock/not-selling?branch_id=" + t.headOffice() + "&hidden=true", ADMIN)))
                .containsExactly("BACK-1");
    }

    @Test
    void frRet139AcrossShopsTheSummaryCountsAnItemLowOnlyWhereItIsLowAndSelling() {
        // LOW-HERE: low at head office and sold there. LOW-QUIET: low at head office, where it does not sell, and
        // sold at branch two, where it is not low. Grouped by category, the summary judges the shops together.
        UUID here = item("LOW-HERE", "5");
        sell(here, "1");
        UUID quiet = item("LOW-QUIET", "5");
        api.stockUp(t.secondBranch(), quiet, "50");
        sell2(quiet);
        JsonNode summary =
                get("/stock/summary?group_by=category&stock_level=low", ADMIN).get("items");
        assertThat(summary).hasSize(1);
        assertThat(summary.get(0).get("label").asString()).isEqualTo("Test Category LOW-HERE");
        assertThat(summary.get(0).get("items_count").asLong()).isEqualTo(1);
        assertThat(codes(get("/stock/all-branches?stock_level=low", ADMIN))).containsExactly("LOW-HERE");
        // The rule off: both are low somewhere.
        RetailTestSupport.sellingRuleOff(t);
        assertThat(get("/stock/summary?group_by=category&stock_level=low", ADMIN)
                        .get("items"))
                .hasSize(2);
    }
}
