package com.rincoltech.bms.search;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.assertj.core.api.SoftAssertions;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.util.UriComponentsBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The server finds the same items in the same order as the phone (issue #1548, ADR-039): every case of
 * {@code itemFilter.cases.json}, which the phone's own test runs too, is asked of each list of items in the database. All data
 * fabricated.
 */
class ItemSearchCasesIT extends IntegrationTest {

    static final Path CASES = Path.of("..", "frontend", "src", "app", "ui", "itemFilter.cases.json");

    static final String PERMISSIONS = RetailTestSupport.ADMIN + ",retail.pricelist.manage";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;

    void business(String name) {
        t = TestDatabase.tenant(name, false, true);
        api = new RetailTestSupport(http, t);
    }

    /** Written as the owner, so a code or a name can hold what an import from years ago left (two spaces, a loose accent). */
    UUID item(String code, String name, String category, JsonNode others, UUID unit) {
        UUID id = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO retail_products (id, tenant_id, code, description, category_id, unit_id, cost_minor,"
                        + " sell_minor, currency) VALUES (?, ?, ?, ?, ?, ?, 100, 200, 'UGX')")
                .params(id, t.tenantId(), code, name, category(category), unit)
                .update();
        if (others != null) {
            others.forEach(n -> otherName(id, n.asString()));
        }
        return id;
    }

    private final Map<String, UUID> categories = new LinkedHashMap<>();

    UUID category(String name) {
        return categories.computeIfAbsent(t.tenantId() + name, k -> api.category(name));
    }

    void otherName(UUID item, String name) {
        TestDatabase.owner()
                .sql("INSERT INTO retail_product_names (id, tenant_id, product_id, name) VALUES (?, ?, ?, ?)")
                .params(UUID.randomUUID(), t.tenantId(), item, name)
                .update();
    }

    List<String> found(String path, Map<String, Object> query) {
        List<String> out = new ArrayList<>();
        page(path, query).get("items").forEach(i -> out.add(i.get("code").asString()));
        return out;
    }

    JsonNode page(String path, Map<String, Object> query) {
        UriComponentsBuilder b = UriComponentsBuilder.fromPath(RetailTestSupport.BASE + path);
        query.keySet().forEach(k -> b.queryParam(k, "{" + k + "}"));
        ResponseEntity<JsonNode> r = http.exchange(
                b.encode().buildAndExpand(query).toUri(),
                HttpMethod.GET,
                new HttpEntity<>(api.headers(PERMISSIONS, "*", Map.of())),
                JsonNode.class);
        assertThat(r.getStatusCode()).as("%s %s %s", path, query, r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    @Test
    void everyCaseOfThePhonesRuleGivesTheSameItemsInTheSameOrderOnEveryListOfItems() throws Exception {
        JsonNode shared = JsonMapper.builder().build().readTree(Files.readString(CASES));
        SoftAssertions all = new SoftAssertions();
        int asked = 0;
        int n = 0;
        for (JsonNode group : shared.get("groups")) {
            business("item-cases-" + n++);
            UUID unit = api.unit("Test unit");
            for (JsonNode i : group.get("items")) {
                String category = i.has("category") ? i.get("category").asString() : "";
                item(
                        i.get("code").asString(),
                        i.get("name").asString(),
                        category.isEmpty() ? "Zz Shelf" : category,
                        i.get("others"),
                        unit);
            }
            for (JsonNode c : group.get("cases")) {
                String typed = c.get("typed").asString();
                List<String> expected = new ArrayList<>();
                c.get("found").forEach(code -> expected.add(code.asString()));
                String branch = t.headOffice().toString();
                Map<String, List<String>> answers = new LinkedHashMap<>();
                answers.put("/products", found("/products", Map.of("query", typed)));
                answers.put("/stock", found("/stock", Map.of("query", typed, "branch_id", branch)));
                answers.put("/stock/all-branches", found("/stock/all-branches", Map.of("query", typed)));
                answers.forEach((path, codes) -> all.assertThat(codes)
                        .as("%s: \"%s\" on %s", group.get("name").asString(), typed, path)
                        .isEqualTo(expected));
                asked++;
            }
        }
        assertThat(asked).isGreaterThan(80);
        all.assertAll();
    }

    /** A row appears once and none is skipped when each page holds one item, through every rank. */
    @Test
    void loadMoreGoesThroughEveryRankInOrder() {
        business("item-cases-paging");
        UUID unit = api.unit("Test unit");
        item("AA1", "Test Whole", "Zz Shelf", null, unit);
        item("AA14", "Aa1 Charger", "Zz Shelf", null, unit);
        item("TST-0301", "Test AA1 Pack", "Zz Shelf", null, unit);
        item("AA19", "Test Cap", "Zz Shelf", null, unit);
        otherName(item("TST-0601", "Test Holder", "Zz Shelf", null, unit), "Aa1 Holder");
        List<String> all = List.of("AA1", "AA14", "TST-0301", "AA19", "TST-0601");
        for (String path : List.of("/products", "/stock/all-branches")) {
            assertThat(found(path, Map.of("query", "aa1"))).as(path).isEqualTo(all);
            List<String> paged = new ArrayList<>();
            String cursor = null;
            for (int i = 0; i < 10; i++) {
                Map<String, Object> query = new LinkedHashMap<>(Map.of("query", "aa1", "limit", 1));
                if (cursor != null) {
                    query.put("cursor", cursor);
                }
                JsonNode body = page(path, query);
                body.get("items").forEach(row -> paged.add(row.get("code").asString()));
                JsonNode next = body.get("next_cursor");
                if (next == null || next.isNull()) {
                    break;
                }
                cursor = next.asString();
            }
            assertThat(paged).as(path).isEqualTo(all);
        }
    }

    /** The prices of a list are searched by the item's name and code only, by the same rule. */
    @Test
    void thePricesOfAPriceListFollowTheRule() {
        business("item-cases-prices");
        UUID unit = api.unit("Test unit");
        String settings = "core.settings.manage";
        String etag = api.get("/settings/capabilities", settings).getHeaders().getETag();
        ResponseEntity<JsonNode> on = api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("price_lists", true),
                settings,
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag));
        assertThat(on.getStatusCode()).as("%s", on.getBody()).isEqualTo(HttpStatus.OK);
        UUID list = RetailTestSupport.id(
                api.post("/price-lists", Map.of("name", "Test Wholesale", "strict", false), PERMISSIONS));
        Map<String, String> items = Map.of("AA13", "LG Remote", "B3", "PLUTO AA", "BLN-0007", "Saachi Blender");
        for (String code : items.keySet()) {
            UUID product = item(code, items.get(code), "Zz Shelf", null, unit);
            TestDatabase.owner()
                    .sql(
                            "INSERT INTO retail_price_list_items (id, tenant_id, price_list_id, product_id, unit_id, min_qty,"
                                    + " price_minor, valid_from) VALUES (?, ?, ?, ?, ?, 0, 300, DATE '2026-01-01')")
                    .params(UUID.randomUUID(), t.tenantId(), list, product, unit)
                    .update();
        }
        String path = "/price-lists/" + list + "/items";
        assertThat(found(path, Map.of("query", "aa"))).containsExactly("B3");
        assertThat(found(path, Map.of("query", "aa1"))).containsExactly("AA13");
        assertThat(found(path, Map.of("query", "aa13"))).containsExactly("AA13");
        assertThat(found(path, Map.of("query", "lender"))).isEmpty();
        assertThat(found(path, Map.of("query", "bln-"))).containsExactly("BLN-0007");
    }

    /** The whole code, the start of a code, a name and an other name of one business are never found by another. */
    @Test
    void anotherBusinessNeverFindsTheItems() {
        business("item-cases-one");
        otherName(item("AA13", "Test Remote", "Zz Shelf", null, api.unit("Test unit")), "Test Kifuba");
        assertThat(found("/products", Map.of("query", "aa13"))).containsExactly("AA13");
        business("item-cases-two");
        item("BB1", "Test Lamp", "Zz Shelf", null, api.unit("Test unit"));
        for (String path : List.of("/products", "/stock/all-branches")) {
            for (String typed : List.of("aa13", "aa1", "remote", "kifuba")) {
                assertThat(found(path, Map.of("query", typed)))
                        .as("%s on %s", typed, path)
                        .isEmpty();
            }
            assertThat(found(path, Map.of("query", "test"))).as(path).containsExactly("BB1");
        }
    }
}
