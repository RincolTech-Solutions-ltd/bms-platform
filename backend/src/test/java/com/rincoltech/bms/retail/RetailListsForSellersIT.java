package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import java.time.Duration;
import java.time.Instant;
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
 * Issue #1808, FR-RET-155, ADR-254: the owner opens a price list to everyone who sells. A seller holds neither
 * {@code retail.pricelist.use} nor {@code .manage}; the switch on the list is what lets them read it and sell from it.
 * Every name and amount is fabricated.
 */
class RetailListsForSellersIT extends IntegrationTest {

    static final String OWNER = ADMIN + ",retail.pricelist.manage,retail.pricelist.use,retail.price.override";
    static final String SELLER = RetailTestSupport.SALES;

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID hq;
    UUID pen;
    UUID piece;
    /** Pen at 90 in it, 100 in the shop. */
    UUID open;
    /** Pen at 60 in it, and not opened to staff. */
    UUID closed;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-staff-list", false, true);
        api = new RetailTestSupport(http, t);
        hq = t.headOffice();
        String etag = api.get("/settings/capabilities", "core.settings.manage")
                .getHeaders()
                .getETag();
        ok(api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("price_lists", true),
                "core.settings.manage",
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag)));
        pen = api.product("SL-PEN", 30, 100);
        piece = UUID.fromString(
                api.get("/products/" + pen, ADMIN).getBody().get("unit_id").asString());
        api.stockUp(hq, pen, "1000");
        open = list(Map.of("name", "Shop trade", "staff_may_use", true));
        closed = list(Map.of("name", "Test Buyer list"));
        price(open, 90);
        price(closed, 60);
    }

    // ---- helpers ---------------------------------------------------------------------------

    static JsonNode ok(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode().is2xxSuccessful()).as("%s", r.getBody()).isTrue();
        return r.getBody();
    }

    UUID list(Map<String, Object> body) {
        return UUID.fromString(
                ok(api.post("/price-lists", body, OWNER)).get("id").asString());
    }

    void price(UUID list, long minor) {
        ok(api.post(
                "/price-lists/" + list + "/items",
                Map.of("product_id", pen, "unit_id", piece, "price_minor", minor),
                OWNER));
    }

    ResponseEntity<JsonNode> change(UUID list, Map<String, Object> body, String perms) {
        return api.call(
                HttpMethod.PATCH,
                "/price-lists/" + list,
                body,
                perms,
                "*",
                Map.of(
                        "If-Match",
                        api.get("/price-lists/" + list, OWNER).getHeaders().getETag()));
    }

    void forStaff(UUID list, boolean on) {
        ok(change(list, Map.of("staff_may_use", on), OWNER));
    }

    boolean staffMayUse(UUID list) {
        return ok(api.get("/price-lists/" + list, OWNER)).get("staff_may_use").asBoolean();
    }

    static List<String> ids(JsonNode page) {
        List<String> found = new ArrayList<>();
        page.get("items").forEach(i -> found.add(i.get("id").asString()));
        return found;
    }

    ResponseEntity<JsonNode> sale(String perms, String branches, UUID list, UUID customer, Object... more) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", hq);
        b.put("payment_method", "cash");
        if (list != null) {
            b.put("price_list_id", list);
        }
        if (customer != null) {
            b.put("customer_id", customer);
        }
        b.put("lines", List.of(Map.of("product_id", pen, "qty", "1")));
        for (int i = 0; i < more.length; i += 2) {
            b.put((String) more[i], more[i + 1]);
        }
        return api.postKeyed("/sales", b, perms, branches, UUID.randomUUID().toString());
    }

    ResponseEntity<JsonNode> resolve(String perms, UUID list) {
        return api.post(
                "/prices/resolve",
                Map.of("branch_id", hq, "price_list_id", list, "lines", List.of(Map.of("product_id", pen, "qty", "1"))),
                perms);
    }

    static long charged(JsonNode sale) {
        return sale.get("lines").get(0).get("unit_price_minor").asLong();
    }

    static void refused(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(r.getBody().get("code").asString()).isEqualTo("permission_denied");
    }

    // ---- the switch ------------------------------------------------------------------------

    @Test
    void aNewWholesaleListStartsOpenAndAnyOtherStartsClosed() {
        assertThat(staffMayUse(open)).isTrue();
        assertThat(staffMayUse(closed)).isFalse();
        assertThat(staffMayUse(list(Map.of("name", " wholesale ")))).isTrue();

        // The one a business has from the start, made when it is first opened.
        TestDatabase.Fixture fresh = TestDatabase.tenant("retail-staff-list-new", false, true);
        RetailTestSupport theirs = new RetailTestSupport(http, fresh);
        String etag = theirs.get("/settings/capabilities", "core.settings.manage")
                .getHeaders()
                .getETag();
        ok(theirs.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("price_lists", true),
                "core.settings.manage",
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag)));
        JsonNode made = ok(theirs.call(HttpMethod.PUT, "/price-lists/wholesale", null, OWNER, "*", Map.of()));
        assertThat(made.get("staff_may_use").asBoolean()).isTrue();
        // The owner who does not want it says so when making the list.
        JsonNode asked = ok(theirs.post("/price-lists", Map.of("name", "Trade", "staff_may_use", false), OWNER));
        assertThat(asked.get("staff_may_use").asBoolean()).isFalse();
    }

    /** What every business had before: the column's own default, which the migration gives the rows that are there. */
    @Test
    void aListThatWasThereBeforeStaysClosed() {
        UUID old = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO retail_price_lists (id, tenant_id, name, currency) VALUES (?, ?, 'Wholesale', 'UGX')")
                .params(old, t.tenantId())
                .update();
        assertThat(staffMayUse(old)).isFalse();
        refused(sale(SELLER, "*", old, null));
    }

    @Test
    void theSwitchIsTheOwnersAndIsKeptByAnAppThatDoesNotKnowIt() {
        // Nobody but who manages lists turns it, and the audit says who did.
        refused(change(closed, Map.of("staff_may_use", true), SELLER));
        forStaff(closed, true);
        assertThat(TestDatabase.owner()
                        .sql(
                                "SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'retail.price_list.updated'"
                                        + " AND data::text LIKE '%staff_may_use%'")
                        .param(t.tenantId())
                        .query(Long.class)
                        .single())
                .isEqualTo(1);
        // An older app sends the name and the rest, never the switch: it stays as it is.
        ok(change(closed, Map.of("name", "Test Buyer list 2", "strict", true, "active", true), OWNER));
        assertThat(staffMayUse(closed)).isTrue();
    }

    // ---- reading ---------------------------------------------------------------------------

    @Test
    void aSellerReadsOnlyTheListsOpenedToStaff() {
        JsonNode seen = ok(api.get("/price-lists", SELLER));
        assertThat(ids(seen)).containsExactly(open.toString());
        assertThat(seen.toString()).doesNotContain("Test Buyer list");
        assertThat(ids(ok(api.get("/price-lists", OWNER)))).contains(open.toString(), closed.toString());

        JsonNode prices = ok(api.get("/price-lists/" + open + "/items?include_ended=true", SELLER));
        assertThat(prices.get("items")).hasSize(1);
        assertThat(prices.get("items").get(0).get("price_minor").asLong()).isEqualTo(90);
        assertThat(prices.toString()).doesNotContain("below_cost", "lowest_price", "cost_minor");
        // A closed one answers as one that is not there.
        assertThat(api.get("/price-lists/" + closed + "/items", SELLER).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);

        // The rest of price lists stays the owner's.
        refused(api.get("/price-lists/" + open, SELLER));
        refused(api.get("/customer-groups", SELLER));
        refused(api.post("/price-lists", Map.of("name", "Mine"), SELLER));
        refused(api.post(
                "/price-lists/" + open + "/items",
                Map.of("product_id", pen, "unit_id", piece, "price_minor", 1),
                SELLER));
        // Who does not sell reads none.
        refused(api.get("/price-lists", "retail.stock.read"));
        refused(api.get("/price-lists/" + open + "/items", "retail.stock.read"));

        // Switched off, or closed again: gone from the next answer.
        forStaff(open, false);
        assertThat(ids(ok(api.get("/price-lists", SELLER)))).isEmpty();
        forStaff(open, true);
        ok(change(open, Map.of("active", false), OWNER));
        assertThat(ids(ok(api.get("/price-lists", SELLER)))).isEmpty();
        assertThat(api.get("/price-lists/" + open + "/items", SELLER).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void aPriceThatHasEndedIsNotShownToASeller() {
        // Changed on its first day: the one before ended.
        price(open, 95);
        JsonNode prices = ok(api.get("/price-lists/" + open + "/items?include_ended=true", SELLER));
        assertThat(prices.get("items")).hasSize(1);
        assertThat(prices.get("items").get(0).get("price_minor").asLong()).isEqualTo(95);
        assertThat(ok(api.get("/price-lists/" + open + "/items?include_ended=true", OWNER))
                        .get("items"))
                .hasSize(2);
    }

    // ---- selling ---------------------------------------------------------------------------

    @Test
    void aSellerSellsFromAnOpenListAndNoOther() {
        assertThat(charged(ok(sale(SELLER, "*", open, null)))).isEqualTo(90);
        assertThat(ok(resolve(SELLER, open))
                        .get("lines")
                        .get(0)
                        .get("unit_price_minor")
                        .asLong())
                .isEqualTo(90);
        refused(sale(SELLER, "*", closed, null));
        refused(resolve(SELLER, closed));
        // A sale that names no list takes the shop's price: an open list is offered, never put on by itself.
        assertThat(charged(ok(sale(SELLER, "*", null, null)))).isEqualTo(100);

        // Closed again counts from the next sale; the owner, who may use any list, is not touched by the switch.
        forStaff(open, false);
        refused(sale(SELLER, "*", open, null));
        refused(resolve(SELLER, open));
        assertThat(charged(ok(sale(OWNER, "*", open, null)))).isEqualTo(90);
        assertThat(charged(ok(sale(OWNER, "*", closed, null)))).isEqualTo(60);
    }

    @Test
    void aCustomersOwnListStaysTheirs() {
        JsonNode added = ok(api.post("/customers", Map.of("name", "Test Buyer 01"), ADMIN));
        UUID buyer = UUID.fromString(added.get("id").asString());
        ok(api.call(
                HttpMethod.PUT,
                "/customers/" + buyer + "/pricing",
                Map.of("price_list_id", closed),
                OWNER,
                "*",
                Map.of("If-Match", added.get("version").asString())));
        // Sold to that customer it applies as before, and to nobody else.
        assertThat(charged(ok(sale(SELLER, "*", null, buyer)))).isEqualTo(60);
        refused(sale(SELLER, "*", closed, null));
        assertThat(ids(ok(api.get("/price-lists", SELLER)))).containsExactly(open.toString());
        // The customer may be sold to at the open list too, when the seller chooses it.
        assertThat(charged(ok(sale(SELLER, "*", open, buyer)))).isEqualTo(90);
    }

    @Test
    void theLimitsOfTheOwnerStayAsTheyAre() {
        String discounts = SELLER + ",retail.price.override";
        // Below cost, below the closed list, and one less than the price in the open list.
        for (long low : List.of(29L, 59L, 89L)) {
            ResponseEntity<JsonNode> r = sale(
                    discounts,
                    "*",
                    open,
                    null,
                    "lines",
                    List.of(Map.of(
                            "product_id",
                            pen,
                            "qty",
                            "1",
                            "unit_price_minor",
                            low,
                            "price_override_reason",
                            "Asked for less")));
            assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
            assertThat(r.getBody().get("code").asString()).isEqualTo("price_below_cost");
        }
    }

    @Test
    void aSaleMadeWithNoNetworkBelowTheOpenListIsRecordedAndMarked() {
        for (long charged : List.of(90L, 89L)) {
            // After the price was set: one set later does not judge it (issue #1790).
            String at = Instant.now().toString();
            JsonNode made = ok(sale(
                    SELLER + ",retail.price.override",
                    "*",
                    open,
                    null,
                    "lines",
                    List.of(Map.of(
                            "product_id",
                            pen,
                            "qty",
                            "1",
                            "unit_price_minor",
                            charged,
                            "price_override_reason",
                            "Asked for less")),
                    "client_sale_id",
                    UUID.randomUUID(),
                    "occurred_at",
                    at,
                    "recorded_offline",
                    true,
                    "prices_as_of",
                    at));
            assertThat(charged(made)).isEqualTo(charged);
            List<String> kinds = new ArrayList<>();
            made.get("device")
                    .get("clashes")
                    .forEach(c -> kinds.add(c.get("kind").asString()));
            assertThat(kinds).isEqualTo(charged == 90 ? List.of() : List.of("below_cost"));
        }
    }

    @Test
    void aSellerOfOneShopSellsFromItThereOnly() {
        assertThat(charged(ok(sale(SELLER, hq.toString(), open, null)))).isEqualTo(90);
        // The same sale by someone who sells only at the other shop of this business.
        ResponseEntity<JsonNode> elsewhere = sale(SELLER, t.secondBranch().toString(), open, null);
        assertThat(elsewhere.getStatusCode()).as("%s", elsewhere.getBody()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(elsewhere.getBody().get("code").asString()).isEqualTo("unknown_branch");
    }

    @Test
    void aSaleMadeWithNoNetworkWhileItWasOpenIsStillRecordedAsCharged() {
        forStaff(open, false);
        Instant at = Instant.now().minus(Duration.ofMinutes(30));
        JsonNode made = ok(sale(
                SELLER,
                "*",
                open,
                null,
                "lines",
                List.of(Map.of("product_id", pen, "qty", "1", "unit_price_minor", 90)),
                "client_sale_id",
                UUID.randomUUID(),
                "occurred_at",
                at.toString(),
                "recorded_offline",
                true,
                "prices_as_of",
                at.minus(Duration.ofHours(1)).toString()));
        assertThat(charged(made)).isEqualTo(90);
        // Marked for the owner to look at, as one from a list switched off is: not as a price the seller typed.
        List<String> kinds = new ArrayList<>();
        made.get("device").get("clashes").forEach(c -> kinds.add(c.get("kind").asString()));
        assertThat(kinds).containsExactly("price_changed");
    }
}
