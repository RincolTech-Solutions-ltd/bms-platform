package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.RetailRolesIT.allowed;
import static com.rincoltech.bms.retail.RetailRolesIT.collectKeys;
import static com.rincoltech.bms.retail.RetailRolesIT.forbidden;
import static com.rincoltech.bms.retail.RetailRolesIT.noCost;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.testsupport.Api;
import com.rincoltech.bms.testsupport.Api.Role;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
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
 * Issue #1652, ADR-247: a person can see buying prices without profit, signed in for real. Each place the decision moves is read
 * by a supervisor alone (no cost), a supervisor with the tick (the cost, no profit), an administrator (both) and a supervisor
 * whose tick is at another shop (nothing where a cost is kept per shop; the price of the whole business where it is one). Every
 * other place answers a person with the tick exactly as one without it. Names and amounts are fabricated.
 */
class RetailBuyingPricesIT extends IntegrationTest {

    static final String R = "/api/v1/retail";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport retail;
    Api api;
    UUID product;
    UUID sale;
    UUID family;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-costs", false, true);
        retail = new RetailTestSupport(http, t);
        api = Api.tenant(http, t.slug());
        product = retail.product("COST-1", 4_000, 7_000);
        retail.stockUp(t.headOffice(), product, "20");
        retail.stockUp(t.secondBranch(), product, "10");
        sale = RetailTestSupport.id(retail.sell(t.headOffice(), "cash", product, "1"));
        ResponseEntity<JsonNode> sizes = retail.post(
                "/product-families",
                Map.of(
                        "name",
                        "Test Lamp",
                        "category_id",
                        retail.category("Test Lamps"),
                        "unit_id",
                        retail.unit("u-lamp"),
                        "cost_minor",
                        3_000,
                        "sell_minor",
                        5_000,
                        "sizes",
                        List.of("Small", "Large")),
                RetailTestSupport.ADMIN);
        family = RetailTestSupport.id(sizes);
    }

    String signIn(String name, Role... roles) {
        String email = Api.email(name);
        UUID id = Api.staff(t, email, roles);
        return api.signIn(id, email, Api.PASSWORD, null).accessToken();
    }

    ResponseEntity<JsonNode> get(String path, String token) {
        return api.get(R + path, token);
    }

    JsonNode body(String path, String token) {
        ResponseEntity<JsonNode> r = get(path, token);
        allowed(r, path);
        return r.getBody();
    }

    /** The supervisor of the head office, nothing else. */
    String supervisor() {
        return signIn("plain", new Role("retail_supervisor", t.headOffice()));
    }

    /** The same, with buying prices at the head office. */
    String ticked() {
        return signIn(
                "ticked", new Role("retail_supervisor", t.headOffice()), new Role("retail_costs", t.headOffice()));
    }

    static Set<String> keys(JsonNode node) {
        List<String> out = new ArrayList<>();
        collectKeys(node, out);
        return new TreeSet<>(out);
    }

    /** Nothing from which the profit was worked out by the server: no profit, no margin, no value at the selling price. */
    static void noProfit(JsonNode body, String what) {
        assertThat(keys(body))
                .as(what)
                .noneMatch(k -> k.contains("profit")
                        || k.contains("margin")
                        || k.contains("expected_")
                        || k.equals("value_minor")
                        || k.contains("no_selling_price")
                        || k.contains("inventory")
                        || k.contains("minimum_profit")
                        || k.contains("minimum_price"));
    }

    /** One row of a list, by the item. */
    JsonNode item(JsonNode items) {
        for (JsonNode i : items) {
            if (product.toString()
                    .equals(i.path(i.has("product_id") ? "product_id" : "id").asString())) {
                return i;
            }
        }
        throw new AssertionError("the item is not in " + items);
    }

    // ---- The places that moved -----------------------------------------------------------------------------

    @Test
    void aSupervisorWithoutTheTickSeesNoCostInAnyOfThePlaces() {
        String plain = supervisor();
        for (String path : places()) {
            assertThat(keys(body(path, plain)))
                    .as(path)
                    .filteredOn(k -> !k.endsWith("_visible"))
                    .noneMatch(k -> k.contains("cost") || k.contains("buying"));
            noProfit(body(path, plain), path);
        }
    }

    List<String> places() {
        return List.of(
                "/products",
                "/products/" + product,
                "/products/" + product + "/price-history",
                "/product-families/" + family,
                "/stock?branch_id=" + t.headOffice(),
                "/stock/all-branches",
                "/stock/items/" + product,
                "/stock/summary?group_by=branch,category",
                "/stock/summary?group_by=category&branch_id=" + t.headOffice(),
                "/reports/valuation",
                "/reports/valuation?branch_id=" + t.headOffice());
    }

    @Test
    void withTheTickTheBuyingPriceShowsInEachPlaceAndNoProfitInAny() {
        String ticked = ticked();
        for (String path : places()) {
            noProfit(body(path, ticked), path);
        }
        assertThat(item(body("/products", ticked).get("items"))
                        .get("cost_minor")
                        .asLong())
                .isEqualTo(4_000);
        assertThat(body("/products/" + product, ticked).get("cost_minor").asLong())
                .isEqualTo(4_000);
        assertThat(keys(body("/product-families/" + family, ticked)))
                .as("an item with sizes, its price and each size's")
                .contains("cost_minor");
        JsonNode history =
                body("/products/" + product + "/price-history", ticked).get("items");
        assertThat(history.get(0).get("new_cost_minor").asLong()).isEqualTo(4_000);
        assertThat(item(body("/stock?branch_id=" + t.headOffice(), ticked).get("items"))
                        .get("cost_minor")
                        .asLong())
                .isEqualTo(4_000);
        assertThat(item(body("/stock/all-branches", ticked).get("items"))
                        .get("cost_minor")
                        .asLong())
                .isEqualTo(4_000);
        assertThat(body("/stock/items/" + product, ticked)
                        .get("shops")
                        .get(0)
                        .get("avg_cost_minor")
                        .asLong())
                .isEqualTo(4_000);
        // 19 left at 4,000.
        assertThat(body("/stock/summary?group_by=branch,category", ticked)
                        .get("total")
                        .get("cost_minor")
                        .asLong())
                .isEqualTo(76_000);
        JsonNode valuation = body("/reports/valuation", ticked);
        assertThat(valuation.get("value_at_cost_minor").asLong()).isEqualTo(76_000);
        assertThat(item(valuation.get("rows")).get("value_at_cost_minor").asLong())
                .isEqualTo(76_000);
        assertThat(valuation.get("branches").get(0).get("value_at_cost_minor").asLong())
                .isEqualTo(76_000);
        assertThat(valuation.get("categories").get(0).get("value_at_cost_minor").asLong())
                .isEqualTo(76_000);
    }

    @Test
    void anAdministratorKeepsCostAndProfitTogether() {
        String owner = signIn("owner", new Role("tenant_admin", null));
        JsonNode valuation = body("/reports/valuation", owner);
        assertThat(valuation.get("value_at_cost_minor").asLong()).isEqualTo(116_000);
        assertThat(valuation.get("expected_sales_minor").asLong()).isEqualTo(203_000);
        assertThat(valuation.get("expected_profit_minor").asLong()).isEqualTo(87_000);
        JsonNode total = body("/stock/summary?group_by=branch,category", owner).get("total");
        assertThat(total.get("cost_minor").asLong()).isEqualTo(116_000);
        assertThat(total.get("value_minor").asLong()).isEqualTo(203_000);
        assertThat(body("/products/" + product, owner).get("cost_minor").asLong())
                .isEqualTo(4_000);
        assertThat(body("/sales/" + sale, owner).has("profit_minor")).isTrue();
    }

    @Test
    void aTickAtAnotherShopShowsNoCostOfThisShopButTheLastPricePaidIsOneForTheBusiness() {
        // Supervises both shops, and sees buying prices at the second only.
        String elsewhere = signIn(
                "elsewhere",
                new Role("retail_supervisor", t.headOffice()),
                new Role("retail_supervisor", t.secondBranch()),
                new Role("retail_costs", t.secondBranch()));
        for (String path : List.of(
                "/stock?branch_id=" + t.headOffice(),
                "/stock/summary?group_by=category&branch_id=" + t.headOffice(),
                "/reports/valuation?branch_id=" + t.headOffice())) {
            assertThat(keys(body(path, elsewhere))).as(path).noneMatch(k -> k.contains("cost"));
        }
        // Over both shops only the second's figures, and no total that would give the first one away.
        JsonNode valuation = body("/reports/valuation", elsewhere);
        assertThat(valuation.has("value_at_cost_minor")).isFalse();
        valuation
                .get("categories")
                .forEach(c -> assertThat(c.has("value_at_cost_minor")).isFalse());
        for (JsonNode b : valuation.get("branches")) {
            boolean second =
                    t.secondBranch().toString().equals(b.get("branch_id").asString());
            assertThat(b.has("value_at_cost_minor")).as("%s", b).isEqualTo(second);
        }
        assertThat(keys(body("/stock/summary?group_by=branch", elsewhere))).noneMatch(k -> k.contains("cost"));
        for (JsonNode s : body("/stock/items/" + product, elsewhere).get("shops")) {
            boolean second =
                    t.secondBranch().toString().equals(s.get("branch_id").asString());
            assertThat(s.has("avg_cost_minor")).as("%s", s).isEqualTo(second);
        }
        noProfit(valuation, "valuation");
        // ADR-247: the last price paid and its history are kept once for the business, so the tick at any shop shows
        // them.
        assertThat(body("/products/" + product, elsewhere).get("cost_minor").asLong())
                .isEqualTo(4_000);
        assertThat(keys(body("/products/" + product + "/price-history", elsewhere)))
                .contains("new_cost_minor");
    }

    @Test
    void aStorekeeperSeesNoPriceEvenWithTheRole() {
        String keeper = signIn(
                "keeper", new Role("retail_storekeeper", t.headOffice()), new Role("retail_costs", t.headOffice()));
        noCost(get("/products/" + product, keeper), "one item");
        noCost(get("/stock?branch_id=" + t.headOffice(), keeper), "stock");
        noCost(get("/stock/summary?group_by=branch", keeper), "stock summary");
        noCost(get("/reports/valuation", keeper), "valuation");
        forbidden(get("/products/" + product + "/price-history", keeper), "price history");
        // The role alone opens nothing.
        String alone = signIn("alone", new Role("retail_costs", t.headOffice()));
        forbidden(get("/products", alone), "items");
        forbidden(get("/reports/valuation", alone), "valuation");
    }

    // ---- The places that stay ------------------------------------------------------------------------------

    /**
     * Every other read answers one person with the very same answer before and after the tick, figures and all, with rows in the
     * lists: a supervisor, a sales person, and a sales person who also buys. A place that starts to ask for retail.cost.read, or
     * that adds or changes a figure for its holder, fails here.
     */
    @Test
    void everyOtherPlaceAnswersAsWithoutTheTick() {
        Rows rows = rows();
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        String days = "from=" + today + "&to=" + today;
        List<String> stay = List.of(
                "/sales",
                "/sales/" + sale,
                "/sales/summary?group_by=branch,item",
                "/stock/movements",
                "/stock/items/" + product + "/movements",
                "/usage/summary?group_by=branch,item",
                "/stock/not-selling?branch_id=" + t.headOffice(),
                "/stock/minimum-suggestions?branch_id=" + t.headOffice(),
                "/transfers",
                "/transfers/" + rows.transfer(),
                "/products/" + product + "/units",
                "/orders",
                "/orders/" + rows.order(),
                "/orders/board",
                "/customers",
                "/quotations",
                "/quotations/" + rows.quotation(),
                "/purchases",
                "/purchases/" + rows.purchase(),
                "/purchase-orders",
                "/purchase-orders/" + rows.purchaseOrder(),
                "/goods-receipts",
                "/purchases/summary?group_by=branch",
                "/suppliers",
                "/reports/stock-health",
                "/reports/stock-health/damage-share",
                "/reports/stock-by-location",
                "/reports/transfers-in-flight",
                "/reports/sales-analysis?" + days,
                "/reports/item-by-shop?" + days,
                "/reports/margins",
                "/reports/business-evaluation",
                "/reports/business-evaluation/profit",
                "/reports/profit/daily?" + days,
                "/reports/dashboard",
                "/reports/home",
                "/reports/credit-control",
                "/reports/cash/daily",
                "/controls/summary",
                "/price-lists",
                "/price-lists/" + rows.priceList() + "/items",
                "/settings/capabilities");
        for (List<String> roles : List.of(
                List.of("retail_supervisor"), List.of("retail_sales"), List.of("retail_sales", "retail_purchasing"))) {
            String email = Api.email("same");
            UUID person = Api.staff(
                    t,
                    email,
                    roles.stream().map(r -> new Role(r, t.headOffice())).toArray(Role[]::new));
            String token = api.signIn(person, email, Api.PASSWORD, null).accessToken();
            if (roles.contains("retail_sales")) {
                // A sale of their own, so their own figures are not empty.
                allowed(
                        post(
                                "/sales",
                                Map.of(
                                        "branch_id",
                                        t.headOffice(),
                                        "payment_method",
                                        "cash",
                                        "lines",
                                        List.of(Map.of("product_id", product, "qty", "1"))),
                                token,
                                null),
                        "their own sale");
            }
            Map<String, ResponseEntity<JsonNode>> before = new LinkedHashMap<>();
            stay.forEach(path -> before.put(path, get(path, token)));
            assertThat(body("/products/" + product, token).has("cost_minor")).isFalse();
            // The same person, given the tick: the server reads what a person holds on every request.
            TestDatabase.owner()
                    .sql("INSERT INTO user_role_assignments (id, tenant_id, user_id, role_key, branch_id, granted_by)"
                            + " VALUES (?, ?, ?, 'retail_costs', ?, ?)")
                    .params(UUID.randomUUID(), t.tenantId(), person, t.headOffice(), person)
                    .update();
            assertThat(body("/products/" + product, token).has("cost_minor"))
                    .as("the tick counts for %s", roles)
                    .isTrue();
            int read = 0;
            List<String> differs = new ArrayList<>();
            for (String path : stay) {
                ResponseEntity<JsonNode> after = get(path, token);
                String what = roles + " " + path;
                assertThat(after.getStatusCode())
                        .as(what)
                        .isEqualTo(before.get(path).getStatusCode());
                if (after.getStatusCode().is2xxSuccessful()) {
                    read++;
                    if (!after.getBody().equals(before.get(path).getBody())) {
                        differs.add(what + ": " + before.get(path).getBody() + " then " + after.getBody());
                    }
                }
            }
            assertThat(differs).isEmpty();
            assertThat(read).as("the reads %s may open", roles).isGreaterThanOrEqualTo(5);
        }
        String ticked = ticked();
        forbidden(get("/reports/margins", ticked), "margins");
        forbidden(get("/reports/profit/daily?" + days, ticked), "daily profit");
        forbidden(get("/reports/business-evaluation", ticked), "evaluation");
        assertThat(keys(body("/sales/" + sale, ticked)))
                .as("the cost of goods on a sale line")
                .noneMatch(k -> k.contains("cost") || k.contains("profit"));
        assertThat(keys(body("/stock/movements", ticked)))
                .as("the cost of a movement")
                .noneMatch(k -> k.contains("cost"));
    }

    /**
     * The places only an administrator's permissions open today: price lists, packs and quotations to manage. Asked with those
     * permissions but no profit, with and without retail.cost.read, so a role given them later is covered too. The pack and the
     * list price are below the price paid: the mark for that is worked out from cost and stays with profit.
     */
    @Test
    void theManagingPlacesAnswerAsWithoutTheTick() {
        Rows rows = rows();
        String manages = MANAGES.replace(",retail.profit.read", "");
        String ticked = manages + ",retail.cost.read";
        assertThat(retail.get("/products/" + product, manages).getBody().has("cost_minor"))
                .isFalse();
        assertThat(retail.get("/products/" + product, ticked).getBody().has("cost_minor"))
                .as("the tick counts")
                .isTrue();
        List<String> differs = new ArrayList<>();
        for (String path : List.of(
                "/products/" + product + "/units",
                "/price-lists",
                "/price-lists/" + rows.priceList(),
                "/price-lists/" + rows.priceList() + "/items",
                "/quotations",
                "/quotations/" + rows.quotation(),
                "/orders",
                "/orders/" + rows.order(),
                "/transfers",
                "/transfers/" + rows.transfer(),
                "/usage/summary?group_by=branch,item",
                "/purchases",
                "/purchases/" + rows.purchase(),
                "/purchase-orders",
                "/purchase-orders/" + rows.purchaseOrder())) {
            ResponseEntity<JsonNode> before = retail.get(path, manages);
            allowed(before, path);
            assertThat(before.getBody().has("items")
                            && before.getBody().get("items").isEmpty())
                    .as("%s has rows", path)
                    .isFalse();
            JsonNode after = retail.get(path, ticked).getBody();
            if (!before.getBody().equals(after)) {
                differs.add(path + ": " + before.getBody() + " then " + after);
            }
        }
        assertThat(differs).isEmpty();
        Map<String, Object> ask = Map.of(
                "branch_id",
                t.headOffice(),
                "customer_id",
                rows.buyer(),
                "lines",
                List.of(Map.of("product_id", product, "qty", "1")));
        ResponseEntity<JsonNode> before = retail.post("/prices/resolve", ask, manages);
        allowed(before, "the price of a line");
        assertThat(retail.post("/prices/resolve", ask, ticked).getBody()).isEqualTo(before.getBody());
    }

    /** What an administrator's permissions open over the matrix column of the tests. */
    static final String MANAGES = RetailTestSupport.ADMIN + ",retail.pricelist.manage,retail.pricelist.use,"
            + "retail.document.issue,retail.order.manage";

    record Rows(
            UUID transfer, UUID order, UUID quotation, UUID purchase, UUID purchaseOrder, UUID priceList, UUID buyer) {}

    /** One of each thing a list shows, so no list compared is empty: a pack and a list price both below the price paid. */
    Rows rows() {
        for (String feature : List.of("units", "price_lists", "documents", "purchasing")) {
            String settings = "core.settings.manage," + RetailTestSupport.ADMIN;
            String etag =
                    retail.get("/settings/capabilities", settings).getHeaders().getETag();
            allowed(
                    retail.call(
                            HttpMethod.PUT,
                            "/settings/capabilities",
                            Map.of(feature, true),
                            settings,
                            "*",
                            etag == null ? Map.of() : Map.of("If-Match", etag)),
                    feature);
        }
        String today = LocalDate.now(BusinessClock.DEFAULT_ZONE).toString();
        List<Map<String, Object>> one = List.of(Map.of("product_id", product, "qty", "1"));
        UUID box = retail.unitOrExisting("Box");
        made("/products/" + product + "/units", Map.of("unit_id", box, "factor", "12", "sell_minor", 40_000));
        UUID transfer = made(
                "/transfers", Map.of("from_branch_id", t.headOffice(), "to_branch_id", t.secondBranch(), "lines", one));
        made("/usage", Map.of("branch_id", t.headOffice(), "kind", "damaged", "reason", "Test breakage", "lines", one));
        UUID purchase = made(
                "/purchases",
                Map.of(
                        "purchased_on",
                        today,
                        "payment_method",
                        "cash",
                        "lines",
                        List.of(Map.of(
                                "product_id",
                                product,
                                "cost_minor",
                                4_000,
                                "qty_by_branch",
                                List.of(Map.of("branch_id", t.headOffice(), "qty", "5"))))));
        UUID supplier = made("/suppliers", Map.of("name", "Test Supplier 01"));
        UUID purchaseOrder = made(
                "/purchase-orders",
                Map.of(
                        "branch_id",
                        t.headOffice(),
                        "supplier_id",
                        supplier,
                        "lines",
                        List.of(Map.of("product_id", product, "qty", "4", "cost_minor", 4_000))));
        UUID list = made("/price-lists", Map.of("name", "Test Wholesale", "strict", false));
        String piece = retail.get("/products/" + product, RetailTestSupport.ADMIN)
                .getBody()
                .get("unit_id")
                .asString();
        made("/price-lists/" + list + "/items", Map.of("product_id", product, "unit_id", piece, "price_minor", 3_500));
        UUID buyer = made("/customers", Map.of("name", "Test Buyer 01"));
        UUID quotation = made(
                "/quotations",
                Map.of(
                        "branch_id",
                        t.headOffice(),
                        "customer_id",
                        buyer,
                        "valid_until",
                        LocalDate.parse(today).plusDays(10).toString(),
                        "lines",
                        one));
        UUID order = made(
                "/orders",
                Map.of(
                        "branch_id",
                        t.headOffice(),
                        "source",
                        "whatsapp",
                        "customer_name",
                        "Test Customer 09",
                        "customer_phone",
                        "+256700000019",
                        "delivery_place",
                        "Test Place, Plot 9",
                        "delivery_date",
                        today,
                        "delivery_fee_minor",
                        1_000,
                        "lines",
                        one));
        return new Rows(transfer, order, quotation, purchase, purchaseOrder, list, buyer);
    }

    UUID made(String path, Object body) {
        ResponseEntity<JsonNode> r =
                retail.postKeyed(path, body, MANAGES, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s %s", path, r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    @Test
    void theTickChangesNothing() {
        String ticked = ticked();
        forbidden(
                post(
                        "/products",
                        Map.of("code", "COST-2", "description", "Test item", "sell_minor", 100),
                        ticked,
                        null),
                "add an item");
        String etag = retail.get("/products/" + product, RetailTestSupport.ADMIN)
                .getHeaders()
                .getETag();
        forbidden(
                post(
                        "/products/" + product + "/prices",
                        Map.of("sell_minor", 7_500, "cost_minor", 4_500, "reason", "Test change"),
                        ticked,
                        etag),
                "change a price");
        forbidden(
                post(
                        "/purchases",
                        Map.of(
                                "purchased_on",
                                LocalDate.now(BusinessClock.DEFAULT_ZONE).toString(),
                                "payment_method",
                                "cash",
                                "lines",
                                List.of(Map.of(
                                        "product_id",
                                        product,
                                        "cost_minor",
                                        4_000,
                                        "qty_by_branch",
                                        List.of(Map.of("branch_id", t.headOffice(), "qty", "1"))))),
                        ticked,
                        null),
                "buy stock");
        forbidden(get("/purchases", ticked), "read purchases");
    }

    ResponseEntity<JsonNode> post(String path, Object body, String token, String etag) {
        Map<String, String> headers = etag == null
                ? Map.of("Idempotency-Key", UUID.randomUUID().toString())
                : Map.of("Idempotency-Key", UUID.randomUUID().toString(), "If-Match", etag);
        return api.call(HttpMethod.POST, R + path, body, token, headers);
    }

    // ---- Giving it -----------------------------------------------------------------------------------------

    @Test
    void anAdministratorGivesItAndItCountsOnTheNextRequestAndIsGoneOnTheNextRequest() {
        String owner = signIn("giver", new Role("tenant_admin", null));
        String email = Api.email("given");
        UUID person = Api.staff(t, email, new Role("retail_supervisor", t.headOffice()));
        String token = api.signIn(person, email, Api.PASSWORD, null).accessToken();
        assertThat(body("/products/" + product, token).has("cost_minor")).isFalse();

        Map<String, Object> supervisor = Map.of("role_key", "retail_supervisor", "branch_id", t.headOffice());
        Map<String, Object> costs = Map.of("role_key", "retail_costs", "branch_id", t.headOffice());
        assertThat(roles(person, List.of(supervisor, costs), owner).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        // The session that was open already, with no new sign-in.
        assertThat(body("/products/" + product, token).get("cost_minor").asLong())
                .isEqualTo(4_000);
        assertThat(roles(person, List.of(supervisor), owner).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(body("/products/" + product, token).has("cost_minor")).isFalse();

        // Only an administrator gives it.
        assertThat(roles(person, List.of(supervisor, costs), token).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
    }

    ResponseEntity<JsonNode> roles(UUID person, List<Map<String, Object>> roles, String token) {
        return api.call(
                HttpMethod.PUT,
                "/api/v1/users/" + person + "/roles",
                roles,
                token,
                Map.of("If-Match", String.valueOf(Api.userVersion(person))));
    }
}
