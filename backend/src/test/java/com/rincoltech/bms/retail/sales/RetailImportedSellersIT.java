package com.rincoltech.bms.retail.sales;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.sql.Date;
import java.time.LocalDate;
import java.util.HashMap;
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
 * Imported sellers by their source name (issue #1252, ADR-190). Sales imported from a shop's old system are made by the
 * import, which is not a user of the business; the old seller is kept in {@code retail_import_refs.source_user}. The
 * salesperson level of All sales, its seller filter, the sales list under it and the sales analysis's By seller all group
 * such a sale under its source name; "Unknown" only for an imported sale with no source name; another business's imported
 * sales, under the same name, are never counted; and no user account is made. Names and amounts are fabricated.
 */
class RetailImportedSellersIT extends IntegrationTest {

    static final String CHAIN = "branch,year,month,seller,day,category,item";

    /** The {@code created_by} of every imported sale (RetailHistory.IMPORT_ACTOR). */
    static final UUID IMPORT = new UUID(0L, 0L);

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    TestDatabase.Fixture other;
    RetailTestSupport api;
    RetailTestSupport otherApi;
    UUID product;
    UUID otherProduct;
    LocalDate day;
    List<UUID> oldA;
    UUID oldB;
    UUID nameless;
    UUID otherOldA;

    @BeforeEach
    void setUp() {
        day = LocalDate.now(BusinessClock.DEFAULT_ZONE).minusDays(3);
        t = TestDatabase.tenant("retail-impsel", false, true);
        other = TestDatabase.tenant("retail-impsel-b", false, true);
        api = new RetailTestSupport(http, t);
        otherApi = new RetailTestSupport(http, other);
        product = api.product("IMS-1", 600, 1_000);
        otherProduct = otherApi.product("IMS-1", 600, 1_000);
        api.stockUp(t.headOffice(), product, "50");
        // A live sale by a user of the business, who keeps their own name.
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, email, status)"
                        + " VALUES (?, ?, 'staff', 'Test Seller Live', ?, 'active')")
                .params(api.userId(), t.tenantId(), "u" + api.userId() + "@example.test")
                .update();
        Map<String, Object> body = Map.of(
                "branch_id",
                t.headOffice(),
                "payment_method",
                "cash",
                "sale_date",
                day.toString(),
                "lines",
                List.of(Map.of("product_id", product, "qty", "1")));
        ResponseEntity<JsonNode> live =
                api.postKeyed("/sales", body, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(live.getStatusCode()).as("%s", live.getBody()).isEqualTo(HttpStatus.CREATED);
        // Imported sales: two by Test Old Seller A, one by Test Old Seller B, one with no source name.
        oldA = List.of(
                imported(t, product, "IMS-A1", 2, "Test Old Seller A"),
                imported(t, product, "IMS-A2", 3, "Test Old Seller A"));
        oldB = imported(t, product, "IMS-B1", 4, "Test Old Seller B");
        nameless = imported(t, product, "IMS-N1", 5, null);
        // Another business's imported sale under the same name, and one under a name only it has.
        otherOldA = imported(other, otherProduct, "IMS-A1", 7, "Test Old Seller A");
        imported(other, otherProduct, "IMS-Z1", 8, "Test Old Seller Z");
    }

    /** An imported sale of {@code qty} units at 1,000 (cost 600) made by the import; its import record names the seller. */
    UUID imported(TestDatabase.Fixture f, UUID p, String no, int qty, String sourceUser) {
        UUID sale = UUID.randomUUID();
        TestDatabase.owner()
                .sql("""
                        INSERT INTO retail_sales (id, tenant_id, branch_id, sale_no, sale_date, payment_method, currency,
                            total_minor, cost_total_minor, paid_minor, status, historical, created_by)
                        VALUES (?, ?, ?, ?, ?, 'cash', (SELECT currency FROM tenants WHERE id = ?), ?, ?, ?, 'completed',
                            true, ?)
                        """)
                .params(
                        sale,
                        f.tenantId(),
                        f.headOffice(),
                        no,
                        Date.valueOf(day),
                        f.tenantId(),
                        qty * 1_000,
                        qty * 600,
                        qty * 1_000,
                        IMPORT)
                .update();
        TestDatabase.owner()
                .sql("""
                        INSERT INTO retail_sale_lines (id, tenant_id, sale_id, line_no, product_id, qty, unit_price_minor,
                            unit_cost_minor, line_total_minor, line_cost_minor)
                        VALUES (gen_random_uuid(), ?, ?, 1, ?, ?, 1000, 600, ?, ?)
                        """)
                .params(f.tenantId(), sale, p, qty, qty * 1_000, qty * 600)
                .update();
        TestDatabase.owner()
                .sql("""
                        INSERT INTO retail_import_refs (tenant_id, source_file, source_ref, target_type, target_id, source_user)
                        VALUES (?, 'sales', ?, 'retail.sale', ?, ?)
                        """)
                .params(f.tenantId(), "SAL-" + no, sale, sourceUser)
                .update();
        return sale;
    }

    /** The key a report gives an old seller: a uuid made from the name (ADR-190). */
    static String keyOf(String name) {
        return TestDatabase.owner()
                .sql("SELECT md5('import-seller:' || ?)::uuid::text")
                .param(name)
                .query(String.class)
                .single();
    }

    String range() {
        return "from=" + day + "&to=" + day;
    }

    JsonNode sellers(RetailTestSupport as, String filters) {
        ResponseEntity<JsonNode> r = as.call(
                HttpMethod.GET,
                "/sales/summary?group_by=" + CHAIN + "&level=seller&" + range() + filters,
                null,
                ADMIN,
                "*",
                Map.of());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    static Map<String, JsonNode> byLabel(JsonNode summary) {
        Map<String, JsonNode> out = new HashMap<>();
        summary.get("items").forEach(g -> out.put(g.get("label").asString(), g));
        return out;
    }

    static Set<String> ids(JsonNode items) {
        Set<String> out = new TreeSet<>();
        items.forEach(i -> out.add(i.get("id").asString()));
        return out;
    }

    @Test
    void importedSalesAreGroupedUnderTheirSourceNamesAndUnknownOnlyWithoutOne() {
        Map<String, JsonNode> groups = byLabel(sellers(api, ""));
        assertThat(groups).containsOnlyKeys("Test Seller Live", "Test Old Seller A", "Test Old Seller B", "Unknown");
        JsonNode a = groups.get("Test Old Seller A");
        assertThat(a.get("key").asString()).isEqualTo(keyOf("Test Old Seller A"));
        assertThat(a.get("sales_count").asLong())
                .as("only this business's two sales")
                .isEqualTo(2);
        assertThat(a.get("total_minor").asLong()).isEqualTo(5_000);
        assertThat(a.get("profit_minor").asLong()).isEqualTo(2_000);
        assertThat(groups.get("Test Old Seller B").get("total_minor").asLong()).isEqualTo(4_000);
        JsonNode unknown = groups.get("Unknown");
        assertThat(unknown.get("key").asString()).as("the import itself").isEqualTo(IMPORT.toString());
        assertThat(unknown.get("sales_count").asLong())
                .as("only the sale with no source name")
                .isEqualTo(1);
        assertThat(unknown.get("total_minor").asLong()).isEqualTo(5_000);
        assertThat(groups.get("Test Seller Live").get("key").asString())
                .isEqualTo(api.userId().toString());

        // No user account is made for an old seller.
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM users WHERE tenant_id = ? AND full_name LIKE 'Test Old Seller%'")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .isZero();
    }

    @Test
    void theSellerFilterFindsExactlyThatNamesSalesAtTheNextLevelAndInTheList() {
        String a = keyOf("Test Old Seller A");
        ResponseEntity<JsonNode> days = api.call(
                HttpMethod.GET,
                "/sales/summary?group_by=" + CHAIN + "&level=day&" + range() + "&seller_id=" + a,
                null,
                ADMIN,
                "*",
                Map.of());
        assertThat(days.getStatusCode()).as("%s", days.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(days.getBody().get("items")).hasSize(1);
        assertThat(days.getBody().get("items").get(0).get("sales_count").asLong())
                .isEqualTo(2);
        assertThat(days.getBody().get("items").get(0).get("total_minor").asLong())
                .isEqualTo(5_000);

        JsonNode list = api.get("/sales?limit=100&" + range() + "&seller_id=" + a, ADMIN)
                .getBody();
        assertThat(ids(list.get("items")))
                .containsExactlyInAnyOrderElementsOf(
                        oldA.stream().map(UUID::toString).toList());
        JsonNode none = api.get("/sales?limit=100&" + range() + "&seller_id=" + IMPORT, ADMIN)
                .getBody();
        assertThat(ids(none.get("items")))
                .as("the import's own id finds only the sale with no source name")
                .containsExactly(nameless.toString());
        JsonNode live = api.get("/sales?limit=100&" + range() + "&seller_id=" + api.userId(), ADMIN)
                .getBody();
        assertThat(live.get("items")).hasSize(1);
        assertThat(ids(live.get("items"))).doesNotContainAnyElementsOf(List.of(oldB.toString(), nameless.toString()));
    }

    @Test
    void theSalesAnalysisNamesTheImportedSellersToo() {
        JsonNode a = api.get("/reports/sales-analysis?" + range(), ADMIN).getBody();
        Map<String, Long> bySeller = new HashMap<>();
        a.get("by_seller")
                .forEach(r -> bySeller.put(
                        r.hasNonNull("label") ? r.get("label").asString() : null,
                        r.get("sales_minor").asLong()));
        assertThat(bySeller)
                .containsEntry("Test Old Seller A", 5_000L)
                .containsEntry("Test Old Seller B", 4_000L)
                .containsEntry("Test Seller Live", 1_000L)
                .doesNotContainKey("Test Old Seller Z");
        assertThat(bySeller).as("the sale with no source name has no name").containsEntry(null, 5_000L);
    }

    @Test
    void anotherBusinessSeesOnlyItsOwnImportedSellers() {
        Map<String, JsonNode> groups = byLabel(sellers(otherApi, ""));
        assertThat(groups).containsOnlyKeys("Test Old Seller A", "Test Old Seller Z");
        assertThat(groups.get("Test Old Seller A").get("sales_count").asLong()).isEqualTo(1);
        assertThat(groups.get("Test Old Seller A").get("total_minor").asLong()).isEqualTo(7_000);
        // The same name's key reads only this business's sale, and never the first business's two.
        JsonNode list = otherApi.get("/sales?limit=100&" + range() + "&seller_id=" + keyOf("Test Old Seller A"), ADMIN)
                .getBody();
        assertThat(ids(list.get("items"))).containsExactly(otherOldA.toString());
    }
}
