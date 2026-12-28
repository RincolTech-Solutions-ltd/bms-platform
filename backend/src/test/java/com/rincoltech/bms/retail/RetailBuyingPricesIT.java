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

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-costs", false, true);
        retail = new RetailTestSupport(http, t);
        api = Api.tenant(http, t.slug());
        product = retail.product("COST-1", 4_000, 7_000);
        retail.stockUp(t.headOffice(), product, "20");
        retail.stockUp(t.secondBranch(), product, "10");
        sale = RetailTestSupport.id(retail.sell(t.headOffice(), "cash", product, "1"));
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
     * Every other read of a supervisor, and of a sales person, answers with and without the tick with the same fields. A place
     * that starts to ask for retail.cost.read, or that adds a cost for its holder, fails here.
     */
    @Test
    void everyOtherPlaceAnswersAsWithoutTheTick() {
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
                "/purchases",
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
                "/settings/capabilities");
        for (String role : List.of("retail_supervisor", "retail_sales")) {
            String plain = signIn("same-" + role.replace("_", ""), new Role(role, t.headOffice()));
            String ticked = signIn(
                    "tick-" + role.replace("_", ""),
                    new Role(role, t.headOffice()),
                    new Role("retail_costs", t.headOffice()));
            int read = 0;
            for (String path : stay) {
                ResponseEntity<JsonNode> before = get(path, plain);
                ResponseEntity<JsonNode> after = get(path, ticked);
                String what = role + " " + path;
                assertThat(after.getStatusCode()).as(what).isEqualTo(before.getStatusCode());
                assertThat(keys(after.getBody())).as(what).isEqualTo(keys(before.getBody()));
                read += after.getStatusCode().is2xxSuccessful() ? 1 : 0;
            }
            assertThat(read).as("the reads %s may open", role).isGreaterThanOrEqualTo(5);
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
