package com.rincoltech.bms.retail.sales;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.testsupport.Api;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Changing the items of an open customer order without cancelling it (issue #393, ADR-052 amendment 1): lines added, removed,
 * made larger and smaller, the stock kept aside following in the same transaction, a rise refused when not enough is free, a
 * change racing the delivery, the agreed prices kept and new lines priced as on a new order, the history, idempotency, and the
 * permissions and branch scope. After every change the stock kept equals what the open orders hold. Names and amounts are
 * fabricated.
 */
class RetailOrderItemChangesIT extends IntegrationTest {

    static final String ORDERS = ADMIN + ",retail.order.manage";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID romper;
    UUID bib;
    UUID cap;
    UUID hq;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("orderitems", false, true);
        // ADR-148 as amended: reasons are off by default; these tests prove the refusals while the Owner asks for them.
        RetailTestSupport.askForReasons(t);
        api = new RetailTestSupport(http, t);
        hq = t.headOffice();
        romper = api.product("OIC-ROMPER", 6_000, 10_000);
        bib = api.product("OIC-BIB", 1_000, 2_500);
        cap = api.product("OIC-CAP", 2_000, 4_000);
    }

    // ---- helpers -------------------------------------------------------------------------------------

    static Map<String, Object> line(UUID product, String qty) {
        Map<String, Object> l = new LinkedHashMap<>();
        l.put("product_id", product);
        l.put("qty", qty);
        return l;
    }

    UUID placed(List<Map<String, Object>> lines) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", hq);
        b.put("source", "whatsapp");
        b.put("customer_name", "Test Customer 02");
        b.put("customer_phone", "+256700000022");
        b.put("delivery_date", LocalDate.now(ZoneId.of("Africa/Kampala")).toString());
        b.put("delivery_fee_minor", 3_000);
        b.put("lines", lines);
        ResponseEntity<JsonNode> r =
                api.postKeyed("/orders", b, ORDERS, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    String etag(UUID order) {
        return api.get("/orders/" + order, ORDERS).getHeaders().getETag();
    }

    ResponseEntity<JsonNode> change(UUID order, List<Map<String, Object>> lines) {
        return change(order, lines, ORDERS, "*", UUID.randomUUID().toString(), etag(order));
    }

    ResponseEntity<JsonNode> change(
            UUID order, List<Map<String, Object>> lines, String permissions, String branches, String key, String etag) {
        Map<String, String> headers = new LinkedHashMap<>();
        if (key != null) {
            headers.put("Idempotency-Key", key);
        }
        if (etag != null) {
            headers.put("If-Match", etag);
        }
        return api.call(
                HttpMethod.POST, "/orders/" + order + "/items", Map.of("lines", lines), permissions, branches, headers);
    }

    BigDecimal kept(UUID item) {
        return TestDatabase.owner()
                .sql(
                        "SELECT reserved_qty FROM retail_stock_balances WHERE tenant_id = ? AND branch_id = ? AND product_id = ?")
                .params(t.tenantId(), hq, item)
                .query(BigDecimal.class)
                .optional()
                .orElse(BigDecimal.ZERO);
    }

    /** reserved_qty of every balance row equals the base quantities of the current lines of the open orders. */
    void assertKeptMatchesOpenOrders() {
        long wrong = TestDatabase.owner()
                .sql("""
                        SELECT count(*) FROM retail_stock_balances b
                          LEFT JOIN (SELECT o.branch_id, l.product_id, sum(l.base_qty) AS q
                                       FROM retail_customer_orders o
                                       JOIN retail_customer_order_lines l ON l.order_id = o.id AND l.revision = o.items_revision
                                      WHERE o.tenant_id = ? AND o.status IN ('ordered', 'packed', 'out_for_delivery')
                                      GROUP BY 1, 2) k ON k.branch_id = b.branch_id AND k.product_id = b.product_id
                         WHERE b.tenant_id = ? AND b.reserved_qty <> coalesce(k.q, 0)
                        """)
                .params(t.tenantId(), t.tenantId())
                .query(Long.class)
                .single();
        assertThat(wrong)
                .as("balance rows whose kept quantity differs from the open orders")
                .isZero();
    }

    static List<String> lines(JsonNode order) {
        List<String> out = new ArrayList<>();
        order.get("lines")
                .forEach(l ->
                        out.add(l.get("code").asString() + " x" + l.get("qty").asString() + " @"
                                + l.get("unit_price_minor").asLong()));
        return out;
    }

    static JsonNode last(JsonNode order) {
        JsonNode history = order.get("history");
        return history.get(history.size() - 1);
    }

    static String code(ResponseEntity<JsonNode> r) {
        return r.getBody().get("code").asString();
    }

    // ---- the changes ---------------------------------------------------------------------------------

    /**
     * A line added, one removed, one made larger, then smaller: the order keeps its number, the stock kept follows each time,
     * the history says what changed and who changed it, and the delivery sells the items as they are now.
     */
    @Test
    void linesAreAddedRemovedMadeLargerAndSmaller() {
        api.stockUp(hq, romper, "10");
        api.stockUp(hq, bib, "10");
        api.stockUp(hq, cap, "10");
        UUID id = placed(List.of(line(romper, "2"), line(bib, "1")));
        String number =
                api.get("/orders/" + id, ORDERS).getBody().get("order_no").asString();
        assertKeptMatchesOpenOrders();

        // Romper 2 to 3, the bib taken off, a cap added.
        ResponseEntity<JsonNode> first = change(id, List.of(line(romper, "3"), line(cap, "1")));
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode o = first.getBody();
        assertThat(o.get("order_no").asString()).isEqualTo(number);
        assertThat(o.get("status").asString()).isEqualTo("ordered");
        assertThat(lines(o)).containsExactly("OIC-ROMPER x3 @10000", "OIC-CAP x1 @4000");
        assertThat(o.get("items_total_minor").asLong()).isEqualTo(34_000);
        assertThat(o.get("total_minor").asLong()).isEqualTo(37_000);
        assertThat(kept(romper)).isEqualByComparingTo("3");
        assertThat(kept(bib)).isEqualByComparingTo("0");
        assertThat(kept(cap)).isEqualByComparingTo("1");
        assertKeptMatchesOpenOrders();
        JsonNode event = last(o);
        assertThat(event.get("step").asString()).isEqualTo("items_changed");
        assertThat(event.get("by_user").asString()).isEqualTo(api.userId().toString());
        assertThat(event.get("at").asString()).isNotBlank();
        assertThat(event.get("note").asString())
                .contains("2 to 3")
                .contains("removed")
                .contains("added 1");

        // Romper 3 to 1.
        ResponseEntity<JsonNode> second = change(id, List.of(line(romper, "1"), line(cap, "1")));
        assertThat(second.getStatusCode()).as("%s", second.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(second.getBody())).containsExactly("OIC-ROMPER x1 @10000", "OIC-CAP x1 @4000");
        assertThat(kept(romper)).isEqualByComparingTo("1");
        assertThat(last(second.getBody()).get("note").asString()).contains("3 to 1");
        assertKeptMatchesOpenOrders();

        // The same items again change nothing and write no history.
        int events = second.getBody().get("history").size();
        ResponseEntity<JsonNode> same = change(id, List.of(line(cap, "1"), line(romper, "1")));
        assertThat(same.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(same.getBody().get("history").size()).isEqualTo(events);
        assertThat(same.getBody().get("version").asInt())
                .isEqualTo(second.getBody().get("version").asInt());

        // Every earlier revision is still there: the lines are never rewritten.
        long written = TestDatabase.owner()
                .sql("SELECT count(*) FROM retail_customer_order_lines WHERE order_id = ?")
                .param(id)
                .query(Long.class)
                .single();
        assertThat(written).isEqualTo(6);

        ResponseEntity<JsonNode> done = api.postKeyed(
                "/orders/" + id + "/deliver",
                Map.of("payment_method", "cash"),
                ORDERS,
                "*",
                UUID.randomUUID().toString());
        assertThat(done.getStatusCode()).as("%s", done.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode sale = api.get("/sales/" + done.getBody().get("sale_id").asString(), ADMIN)
                .getBody();
        assertThat(sale.get("total_minor").asLong()).isEqualTo(14_000);
        assertThat(sale.get("lines")).hasSize(2);
        assertThat(kept(romper)).isEqualByComparingTo("0");
        assertThat(kept(cap)).isEqualByComparingTo("0");
        assertKeptMatchesOpenOrders();
    }

    /** A rise larger than what is free is refused and nothing changes: the lines, the stock kept and the version. */
    @Test
    void aRiseLargerThanTheFreeStockIsRefused() {
        api.stockUp(hq, romper, "4");
        UUID id = placed(List.of(line(romper, "2")));
        placed(List.of(line(romper, "1")));
        String before = etag(id);
        ResponseEntity<JsonNode> refused = change(id, List.of(line(romper, "4")));
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(refused)).isEqualTo("insufficient_stock");
        assertThat(refused.getBody().get("detail").asString())
                .contains("cannot keep 2 more")
                .contains("Test Product OIC-ROMPER")
                .doesNotContain(romper.toString());
        assertThat(kept(romper)).isEqualByComparingTo("3");
        assertThat(etag(id)).isEqualTo(before);
        JsonNode o = api.get("/orders/" + id, ORDERS).getBody();
        assertThat(lines(o)).containsExactly("OIC-ROMPER x2 @10000");
        assertThat(last(o).get("step").asString()).isEqualTo("ordered");
        assertKeptMatchesOpenOrders();
        // What is free can still be added.
        assertThat(change(id, List.of(line(romper, "3"))).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(kept(romper)).isEqualByComparingTo("4");
        assertKeptMatchesOpenOrders();
    }

    /**
     * A packed order may change: it goes back to ordered with its packing cleared, and the history says to pack it again. Once it
     * is out, delivered or cancelled it may not.
     */
    @Test
    void onlyAnOrderedOrPackedOrderChanges() {
        api.stockUp(hq, romper, "10");
        UUID id = placed(List.of(line(romper, "1")));
        assertThat(api.post("/orders/" + id + "/pack", Map.of(), ORDERS).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        ResponseEntity<JsonNode> packed = change(id, List.of(line(romper, "2")));
        assertThat(packed.getStatusCode()).as("%s", packed.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(packed.getBody().get("status").asString()).isEqualTo("ordered");
        assertThat(last(packed.getBody()).get("step").asString()).isEqualTo("items_changed");
        assertThat(last(packed.getBody()).get("note").asString())
                .contains("back to ordered")
                .contains("pack it again");
        Map<String, Object> packing = TestDatabase.owner()
                .sql("SELECT status, packed_at, packed_by FROM retail_customer_orders WHERE id = ?")
                .param(id)
                .query()
                .singleRow();
        assertThat(packing.get("status")).isEqualTo("ordered");
        assertThat(packing.get("packed_at")).isNull();
        assertThat(packing.get("packed_by")).isNull();
        // Packed again, it moves on as before.
        assertThat(api.post("/orders/" + id + "/pack", Map.of(), ORDERS).getStatusCode())
                .isEqualTo(HttpStatus.OK);

        assertThat(api.post("/orders/" + id + "/send", Map.of("delivered_by", "Test Rider 02"), ORDERS)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        ResponseEntity<JsonNode> out = change(id, List.of(line(romper, "3")));
        assertThat(out.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(code(out)).isEqualTo("order_step_not_allowed");
        assertThat(out.getBody().get("detail").asString()).contains("out for delivery");

        UUID cancelled = placed(List.of(line(romper, "1")));
        assertThat(api.post("/orders/" + cancelled + "/cancel", Map.of("reason", "Test reason"), ORDERS)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        ResponseEntity<JsonNode> gone = change(cancelled, List.of(line(romper, "2")));
        assertThat(gone.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(gone.getBody().get("detail").asString()).contains("was cancelled");
        assertThat(kept(romper)).isEqualByComparingTo("2");
        assertKeptMatchesOpenOrders();
    }

    /**
     * A change and the delivery at the same moment are serialised on the order row: either the change lands first and the sale
     * sells the new items, or the delivery does and the change is refused. Either way nothing stays kept and the shelf lost
     * exactly what was sold.
     */
    @Test
    void aChangeRacingTheDeliveryIsSerialised() throws Exception {
        api.stockUp(hq, romper, "10");
        UUID id = placed(List.of(line(romper, "2")));
        String etag = etag(id);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch go = new CountDownLatch(1);
        ResponseEntity<JsonNode> changed;
        ResponseEntity<JsonNode> delivered;
        try {
            Future<ResponseEntity<JsonNode>> c = pool.submit(() -> {
                go.await();
                return change(
                        id,
                        List.of(line(romper, "5")),
                        ORDERS,
                        "*",
                        UUID.randomUUID().toString(),
                        etag);
            });
            Future<ResponseEntity<JsonNode>> d = pool.submit(() -> {
                go.await();
                return api.postKeyed(
                        "/orders/" + id + "/deliver",
                        Map.of("payment_method", "cash"),
                        ORDERS,
                        "*",
                        UUID.randomUUID().toString());
            });
            go.countDown();
            changed = c.get(60, TimeUnit.SECONDS);
            delivered = d.get(60, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }
        assertThat(delivered.getStatusCode()).as("%s", delivered.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode sale = api.get("/sales/" + delivered.getBody().get("sale_id").asString(), ADMIN)
                .getBody();
        BigDecimal sold = new BigDecimal(sale.get("lines").get(0).get("qty").asString());
        if (changed.getStatusCode().equals(HttpStatus.OK)) {
            assertThat(sold).isEqualByComparingTo("5");
        } else {
            assertThat(changed.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
            assertThat(sold).isEqualByComparingTo("2");
        }
        BigDecimal shelf = TestDatabase.owner()
                .sql("SELECT qty FROM retail_stock_balances WHERE tenant_id = ? AND branch_id = ? AND product_id = ?")
                .params(t.tenantId(), hq, romper)
                .query(BigDecimal.class)
                .single();
        assertThat(shelf).isEqualByComparingTo(BigDecimal.TEN.subtract(sold));
        assertThat(kept(romper)).isEqualByComparingTo("0");
        assertKeptMatchesOpenOrders();
    }

    /**
     * FR-RET-106, ADR-148: with reasons off (the default) a new line at a typed price needs no words and keeps "Sold at another
     * price" with the list price beside it; the override permission is still the rule.
     */
    @Test
    void frRet106WithReasonsOffAChangedPriceOnAnOrderNeedsNoWords() {
        RetailTestSupport.reasonsOff(t);
        api.stockUp(hq, romper, "10");
        api.stockUp(hq, cap, "10");
        UUID id = placed(List.of(line(romper, "1")));
        api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("price_lists", true),
                "core.settings.manage",
                "*",
                Map.of(
                        "If-Match",
                        api.get("/settings/capabilities", "core.settings.manage")
                                .getHeaders()
                                .getETag()));
        Map<String, Object> cheaper = line(cap, "1");
        cheaper.put("unit_price_minor", 3_500);
        ResponseEntity<JsonNode> denied = change(
                id,
                List.of(line(romper, "1"), cheaper),
                ORDERS,
                "*",
                UUID.randomUUID().toString(),
                etag(id));
        assertThat(denied.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<JsonNode> allowed = change(
                id,
                List.of(line(romper, "1"), cheaper),
                ORDERS + ",retail.price.override",
                "*",
                UUID.randomUUID().toString(),
                etag(id));
        assertThat(allowed.getStatusCode()).as("%s", allowed.getBody()).isEqualTo(HttpStatus.OK);
        Map<String, Object> stored =
                TestDatabase.owner().sql("""
                        SELECT l.price_source, l.price_override_reason
                          FROM retail_customer_order_lines l JOIN retail_customer_orders o ON o.id = l.order_id
                         WHERE o.id = ? AND l.revision = o.items_revision AND l.product_id = ?
                        """).params(id, cap).query().singleRow();
        assertThat(stored.get("price_source")).isEqualTo("override");
        assertThat(stored.get("price_override_reason")).isEqualTo("Sold at another price");
    }

    /**
     * A line left as it was keeps the price agreed, even after the price changed, the item was switched off or its cost rose
     * above that price; a line whose quantity changed and a new line are priced today; a typed price on a new line is an override
     * that needs the permission and a reason, and is kept as the override of the person who changed it.
     */
    @Test
    void keptLinesKeepTheAgreedPriceAndNewLinesArePricedToday() {
        api.stockUp(hq, romper, "10");
        api.stockUp(hq, bib, "10");
        api.stockUp(hq, cap, "10");
        UUID id = placed(List.of(line(romper, "1"), line(bib, "1")));
        api.editPrices(romper, Map.of("cost_minor", 6_000, "sell_minor", 12_000, "reason", "Test new price"), ADMIN);
        api.editPrices(cap, Map.of("cost_minor", 2_000, "sell_minor", 4_500, "reason", "Test new price"), ADMIN);
        // The bib now costs more than the 2500 agreed, and is switched off.
        api.editPrices(bib, Map.of("cost_minor", 3_000, "sell_minor", 3_500, "reason", "Test new price"), ADMIN);
        String bibTag = api.get("/products/" + bib, ADMIN).getHeaders().getETag();
        assertThat(api.call(
                                HttpMethod.PATCH,
                                "/products/" + bib,
                                Map.of("active", false),
                                ADMIN,
                                "*",
                                Map.of("If-Match", bibTag))
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        ResponseEntity<JsonNode> added = change(id, List.of(line(romper, "1"), line(bib, "1"), line(cap, "1")));
        assertThat(added.getStatusCode()).as("%s", added.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(added.getBody()))
                .containsExactly("OIC-ROMPER x1 @10000", "OIC-BIB x1 @2500", "OIC-CAP x1 @4500");
        // The romper's quantity changed, so it is priced again as on a new order; the bib left as it was keeps its
        // price.
        ResponseEntity<JsonNode> r = change(id, List.of(line(romper, "2"), line(bib, "1"), line(cap, "1")));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(r.getBody())).containsExactly("OIC-ROMPER x2 @12000", "OIC-BIB x1 @2500", "OIC-CAP x1 @4500");
        // A new quantity of the switched-off bib is a new line, refused as on a new order.
        ResponseEntity<JsonNode> off = change(id, List.of(line(romper, "2"), line(bib, "2"), line(cap, "1")));
        assertThat(off.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(off.getBody().toString()).contains("product_inactive");

        String etag = api.get("/orders/" + id, ORDERS).getHeaders().getETag();
        api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("price_lists", true),
                "core.settings.manage",
                "*",
                Map.of(
                        "If-Match",
                        api.get("/settings/capabilities", "core.settings.manage")
                                .getHeaders()
                                .getETag()));
        Map<String, Object> cheaper = line(cap, "1");
        cheaper.put("unit_price_minor", 4_000);
        cheaper.put("price_override_reason", "Test regular customer price");
        ResponseEntity<JsonNode> denied = change(
                id,
                List.of(line(romper, "2"), cheaper),
                ORDERS,
                "*",
                UUID.randomUUID().toString(),
                etag);
        assertThat(denied.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        Map<String, Object> noReason = line(cap, "1");
        noReason.put("unit_price_minor", 4_000);
        ResponseEntity<JsonNode> unexplained = change(
                id,
                List.of(line(romper, "2"), noReason),
                ORDERS + ",retail.price.override",
                "*",
                UUID.randomUUID().toString(),
                etag);
        assertThat(unexplained.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(unexplained)).isEqualTo("override_reason_required");
        ResponseEntity<JsonNode> allowed = change(
                id,
                List.of(line(romper, "2"), cheaper),
                ORDERS + ",retail.price.override",
                "*",
                UUID.randomUUID().toString(),
                etag);
        assertThat(allowed.getStatusCode()).as("%s", allowed.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(allowed.getBody())).containsExactly("OIC-ROMPER x2 @12000", "OIC-CAP x1 @4000");
        assertThat(last(allowed.getBody()).get("note").asString()).contains("price of");
        Map<String, Object> stored =
                TestDatabase.owner().sql("""
                        SELECT l.price_source, l.price_override_reason, l.overridden_by
                          FROM retail_customer_order_lines l JOIN retail_customer_orders o ON o.id = l.order_id
                         WHERE o.id = ? AND l.revision = o.items_revision AND l.product_id = ?
                        """).params(id, cap).query().singleRow();
        assertThat(stored.get("price_source")).isEqualTo("override");
        assertThat(stored.get("price_override_reason")).isEqualTo("Test regular customer price");
        assertThat(stored.get("overridden_by")).isEqualTo(api.userId());
        assertKeptMatchesOpenOrders();
    }

    /** One change per Idempotency-Key: a double tap keeps the stock once and writes one history line. */
    @Test
    void aRepeatedChangeWithTheSameKeyChangesOnce() {
        api.stockUp(hq, romper, "10");
        UUID id = placed(List.of(line(romper, "1")));
        String etag = etag(id);
        String key = UUID.randomUUID().toString();
        ResponseEntity<JsonNode> first = change(id, List.of(line(romper, "3")), ORDERS, "*", key, etag);
        ResponseEntity<JsonNode> second = change(id, List.of(line(romper, "3")), ORDERS, "*", key, etag);
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(second.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(second.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(kept(romper)).isEqualByComparingTo("3");
        long changes = TestDatabase.owner()
                .sql("SELECT count(*) FROM retail_customer_order_events WHERE order_id = ? AND step = 'items_changed'")
                .param(id)
                .query(Long.class)
                .single();
        assertThat(changes).isEqualTo(1);
        // Without a key or without the version read last, nothing changes.
        assertThat(change(id, List.of(line(romper, "2")), ORDERS, "*", null, etag(id))
                        .getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(change(
                                id,
                                List.of(line(romper, "2")),
                                ORDERS,
                                "*",
                                UUID.randomUUID().toString(),
                                null)
                        .getStatusCode())
                .isEqualTo(HttpStatus.PRECONDITION_REQUIRED);
        ResponseEntity<JsonNode> stale = change(
                id, List.of(line(romper, "2")), ORDERS, "*", UUID.randomUUID().toString(), etag);
        assertThat(stale.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(code(stale)).isEqualTo("version_conflict");
        assertThat(kept(romper)).isEqualByComparingTo("3");
        assertKeptMatchesOpenOrders();
    }

    /** Without retail.order.manage: 403. With it at another branch only: the order is not found. */
    @Test
    void thePermissionAndTheBranchAreChecked() {
        api.stockUp(hq, romper, "10");
        UUID id = placed(List.of(line(romper, "1")));
        String etag = etag(id);
        ResponseEntity<JsonNode> none = change(
                id, List.of(line(romper, "2")), ADMIN, "*", UUID.randomUUID().toString(), etag);
        assertThat(none.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<JsonNode> elsewhere = change(
                id,
                List.of(line(romper, "2")),
                ORDERS,
                t.secondBranch().toString(),
                UUID.randomUUID().toString(),
                etag);
        assertThat(elsewhere.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(kept(romper)).isEqualByComparingTo("1");
        assertThat(etag(id)).isEqualTo(etag);
        assertKeptMatchesOpenOrders();
    }

    // ---- more helpers --------------------------------------------------------------------------------
    // JUSTIFICATION-A3: new test cases the review of #421 asked for (races, roles, units, price breaks, overrides, the
    // release invariant); the anchor is only the insertion point at the end of the class.

    static final String PRICES = ADMIN + ",retail.pricelist.manage,retail.pricelist.use";

    void capability(String key) {
        capability(key, true);
    }

    void capability(String key, boolean on) {
        String etag = api.get("/settings/capabilities", "core.settings.manage")
                .getHeaders()
                .getETag();
        ResponseEntity<JsonNode> r = api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of(key, on),
                "core.settings.manage",
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
    }

    UUID placedAs(String permissions, UUID customer, List<Map<String, Object>> lines) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", hq);
        b.put("source", "whatsapp");
        b.put("customer_name", "Test Customer 03");
        if (customer != null) {
            b.put("customer_id", customer);
        }
        b.put("lines", lines);
        ResponseEntity<JsonNode> r =
                api.postKeyed("/orders", b, permissions, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    ResponseEntity<JsonNode> changeAs(
            RetailTestSupport who, UUID order, List<Map<String, Object>> lines, String permissions) {
        return who.call(
                HttpMethod.POST,
                "/orders/" + order + "/items",
                Map.of("lines", lines),
                permissions,
                "*",
                Map.of("Idempotency-Key", UUID.randomUUID().toString(), "If-Match", etag(order)));
    }

    static Map<String, Object> priced(UUID product, String qty, long price, String reason) {
        Map<String, Object> l = line(product, qty);
        l.put("unit_price_minor", price);
        if (reason != null) {
            l.put("price_override_reason", reason);
        }
        return l;
    }

    /**
     * Price lists switched on and a new customer on a list of its own: each price is {item, the least quantity ("0" for none),
     * the price}.
     */
    UUID buyerOnList(String name, List<Object[]> prices) {
        return buyerOnList(name, false, prices);
    }

    UUID buyerOnList(String name, boolean strict, List<Object[]> prices) {
        capability("price_lists");
        UUID list = RetailTestSupport.id(
                api.post("/price-lists", Map.of("name", "Test Wholesale " + name, "strict", strict), PRICES));
        for (Object[] p : prices) {
            UUID product = (UUID) p[0];
            UUID unit = UUID.fromString(api.get("/products/" + product, ADMIN)
                    .getBody()
                    .get("unit_id")
                    .asString());
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("product_id", product);
            item.put("unit_id", unit);
            if (!"0".equals(p[1])) {
                item.put("min_qty", p[1]);
            }
            item.put("price_minor", p[2]);
            ResponseEntity<JsonNode> added = api.post("/price-lists/" + list + "/items", item, PRICES);
            assertThat(added.getStatusCode()).as("%s", added.getBody()).isEqualTo(HttpStatus.CREATED);
        }
        UUID buyer = RetailTestSupport.id(api.post("/customers", Map.of("name", name), ADMIN));
        int version = 0;
        for (JsonNode c : api.get("/customers", ADMIN).getBody().get("items")) {
            if (c.get("id").asString().equals(buyer.toString())) {
                version = c.get("version").asInt();
            }
        }
        ResponseEntity<JsonNode> onList = api.call(
                HttpMethod.PUT,
                "/customers/" + buyer + "/pricing",
                Map.of("price_list_id", list),
                PRICES,
                "*",
                Map.of("If-Match", String.valueOf(version)));
        assertThat(onList.getStatusCode()).as("%s", onList.getBody()).isEqualTo(HttpStatus.OK);
        return buyer;
    }

    /** Every list price of an item is stopped, as End does on the day a price started. */
    void losePrices(UUID product) {
        String yesterday =
                LocalDate.now(ZoneId.of("Africa/Kampala")).minusDays(1).toString();
        List<Map<String, Object>> rows = TestDatabase.owner()
                .sql("SELECT id, price_list_id FROM retail_price_list_items WHERE tenant_id = ? AND product_id = ?")
                .params(t.tenantId(), product)
                .query()
                .listOfRows();
        assertThat(rows).isNotEmpty();
        for (Map<String, Object> row : rows) {
            ResponseEntity<JsonNode> ended = api.call(
                    HttpMethod.PATCH,
                    "/price-lists/" + row.get("price_list_id") + "/items/" + row.get("id"),
                    Map.of("valid_to", yesterday),
                    PRICES,
                    "*",
                    Map.of());
            assertThat(ended.getStatusCode()).as("%s", ended.getBody()).isEqualTo(HttpStatus.OK);
        }
    }

    /** A line of the order by its number, or a new one with 0. */
    static Map<String, Object> numbered(int lineNo, Map<String, Object> line) {
        Map<String, Object> l = new LinkedHashMap<>(line);
        l.put("line_no", lineNo);
        return l;
    }

    JsonNode saleOf(UUID order) {
        ResponseEntity<JsonNode> done = api.postKeyed(
                "/orders/" + order + "/deliver",
                Map.of("payment_method", "cash"),
                ORDERS,
                "*",
                UUID.randomUUID().toString());
        assertThat(done.getStatusCode()).as("%s", done.getBody()).isEqualTo(HttpStatus.OK);
        return api.get("/sales/" + done.getBody().get("sale_id").asString(), ADMIN)
                .getBody();
    }

    /** How the current line of an order for an item was priced, as stored. */
    Map<String, Object> storedLine(UUID order, UUID product) {
        return TestDatabase.owner().sql("""
                        SELECT l.unit_price_minor, l.price_source, l.price_break_min_qty, l.resolved_unit_price_minor,
                               l.price_override_reason, l.overridden_by
                          FROM retail_customer_order_lines l JOIN retail_customer_orders o ON o.id = l.order_id
                         WHERE o.id = ? AND l.revision = o.items_revision AND l.product_id = ?
                        """).params(order, product).query().singleRow();
    }

    BigDecimal shelf(UUID item) {
        return TestDatabase.owner()
                .sql("SELECT qty FROM retail_stock_balances WHERE tenant_id = ? AND branch_id = ? AND product_id = ?")
                .params(t.tenantId(), hq, item)
                .query(BigDecimal.class)
                .single();
    }

    /** What is kept is never below zero nor above the shelf, and equals what the open orders hold. */
    void assertKeptIsSound(UUID item) {
        assertThat(kept(item)).isGreaterThanOrEqualTo(BigDecimal.ZERO);
        assertThat(kept(item)).isLessThanOrEqualTo(shelf(item));
        assertKeptMatchesOpenOrders();
    }

    String signIn(String name, Api.Role... roles) {
        String email = Api.email(name);
        UUID id = Api.staff(t, email, roles);
        return Api.tenant(http, t.slug()).signIn(id, email, Api.PASSWORD, null).accessToken();
    }

    ResponseEntity<JsonNode> changeSignedIn(String token, UUID order, List<Map<String, Object>> lines) {
        return Api.tenant(http, t.slug())
                .call(
                        HttpMethod.POST,
                        RetailTestSupport.BASE + "/orders/" + order + "/items",
                        Map.of("lines", lines),
                        token,
                        Map.of("Idempotency-Key", UUID.randomUUID().toString(), "If-Match", etag(order)));
    }

    // ---- races ---------------------------------------------------------------------------------------

    /**
     * A change and a cancel at the same moment are serialised on the order row: either the change lands and the cancel gives
     * back the new items, or the cancel lands and the change is refused. Either way nothing stays kept.
     */
    @Test
    void aChangeRacingTheCancelIsSerialised() throws Exception {
        api.stockUp(hq, romper, "10");
        UUID id = placed(List.of(line(romper, "2")));
        String etag = etag(id);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch go = new CountDownLatch(1);
        ResponseEntity<JsonNode> changed;
        ResponseEntity<JsonNode> cancelled;
        try {
            Future<ResponseEntity<JsonNode>> c = pool.submit(() -> {
                go.await();
                return change(
                        id,
                        List.of(line(romper, "5")),
                        ORDERS,
                        "*",
                        UUID.randomUUID().toString(),
                        etag);
            });
            Future<ResponseEntity<JsonNode>> x = pool.submit(() -> {
                go.await();
                return api.post("/orders/" + id + "/cancel", Map.of("reason", "Test customer changed mind"), ORDERS);
            });
            go.countDown();
            changed = c.get(60, TimeUnit.SECONDS);
            cancelled = x.get(60, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }
        assertThat(cancelled.getStatusCode()).as("%s", cancelled.getBody()).isEqualTo(HttpStatus.OK);
        if (!changed.getStatusCode().equals(HttpStatus.OK)) {
            assertThat(changed.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
            assertThat(code(changed)).isIn("order_step_not_allowed", "version_conflict");
        }
        assertThat(kept(romper)).isEqualByComparingTo("0");
        assertThat(shelf(romper)).isEqualByComparingTo("10");
        assertKeptMatchesOpenOrders();
    }

    /**
     * A change that keeps one more unit and a till sale of the last free unit at the same moment: exactly one of them gets it, and
     * the shelf never holds less than is kept.
     */
    @Test
    void aChangeRacingATillSaleOfTheSameItemTakesTheLastUnitOnce() throws Exception {
        api.stockUp(hq, romper, "3");
        UUID id = placed(List.of(line(romper, "2")));
        String etag = etag(id);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch go = new CountDownLatch(1);
        ResponseEntity<JsonNode> changed;
        ResponseEntity<JsonNode> sold;
        try {
            Future<ResponseEntity<JsonNode>> c = pool.submit(() -> {
                go.await();
                return change(
                        id,
                        List.of(line(romper, "3")),
                        ORDERS,
                        "*",
                        UUID.randomUUID().toString(),
                        etag);
            });
            Future<ResponseEntity<JsonNode>> s = pool.submit(() -> {
                go.await();
                return api.sell(hq, "cash", romper, "1");
            });
            go.countDown();
            changed = c.get(60, TimeUnit.SECONDS);
            sold = s.get(60, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }
        boolean changeWon = changed.getStatusCode().equals(HttpStatus.OK);
        boolean saleWon = sold.getStatusCode().equals(HttpStatus.CREATED);
        assertThat(changeWon ^ saleWon)
                .as("exactly one takes the last unit: %s / %s", changed.getBody(), sold.getBody())
                .isTrue();
        if (changeWon) {
            assertThat(code(sold)).isEqualTo("insufficient_stock");
            assertThat(kept(romper)).isEqualByComparingTo("3");
            assertThat(shelf(romper)).isEqualByComparingTo("3");
        } else {
            assertThat(code(changed)).isEqualTo("insufficient_stock");
            assertThat(kept(romper)).isEqualByComparingTo("2");
            assertThat(shelf(romper)).isEqualByComparingTo("2");
        }
        assertKeptIsSound(romper);
    }

    // ---- who may change ------------------------------------------------------------------------------

    /** A Storekeeper and Purchasing hold no order permission, so they may not change an order's items. */
    @Test
    void aStorekeeperAndPurchasingMayNotChangeTheItems() {
        api.stockUp(hq, romper, "10");
        UUID id = placed(List.of(line(romper, "1")));
        String keeper = signIn("oickeeper", new Api.Role("retail_storekeeper", hq));
        String buyer = signIn("oicbuyer", new Api.Role("retail_purchasing", hq));
        for (String token : List.of(keeper, buyer)) {
            ResponseEntity<JsonNode> r = changeSignedIn(token, id, List.of(line(romper, "3")));
            assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
            assertThat(code(r)).isEqualTo("permission_denied");
        }
        assertThat(kept(romper)).isEqualByComparingTo("1");
        assertKeptMatchesOpenOrders();
    }

    /**
     * A seller who sees only their own figures (ADR-055) changes an order a colleague took: the change is made, and the history
     * names the seller's own step but not the colleague's.
     */
    @Test
    void aSellerWhoSeesOnlyTheirOwnFiguresChangesAColleaguesOrder() {
        api.stockUp(hq, romper, "10");
        UUID id = placed(List.of(line(romper, "1")));
        String email = Api.email("oicseller");
        UUID seller = Api.staff(t, email, new Api.Role("retail_sales", hq));
        String token = Api.tenant(http, t.slug())
                .signIn(seller, email, Api.PASSWORD, null)
                .accessToken();
        ResponseEntity<JsonNode> r = changeSignedIn(token, id, List.of(line(romper, "2")));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode history = r.getBody().get("history");
        JsonNode taken = history.get(0).get("by_user");
        assertThat(taken == null || taken.isNull())
                .as("the colleague who took the order is not named")
                .isTrue();
        assertThat(last(r.getBody()).get("step").asString()).isEqualTo("items_changed");
        assertThat(last(r.getBody()).get("by_user").asString()).isEqualTo(seller.toString());
        assertThat(kept(romper)).isEqualByComparingTo("2");
        assertKeptMatchesOpenOrders();
    }

    /** An order at a branch made a store since it was taken cannot change: a store never sells. */
    @Test
    void aStoreRefusesTheChange() {
        api.stockUp(hq, romper, "10");
        UUID id = placed(List.of(line(romper, "1")));
        TestDatabase.owner()
                .sql("UPDATE branches SET sells_goods = false WHERE id = ?")
                .param(hq)
                .update();
        ResponseEntity<JsonNode> r = change(id, List.of(line(romper, "2")));
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(r)).isEqualTo("branch_does_not_sell");
        assertThat(kept(romper)).isEqualByComparingTo("1");
        assertKeptMatchesOpenOrders();
    }

    // ---- units, price breaks and overrides -----------------------------------------------------------

    /**
     * Lines in a pack keep and give back stock in base units: a carton of six, then two, then a carton and three pieces as two
     * lines of the same item, then everything given back on cancel.
     */
    @Test
    void packLinesKeepAndGiveBackBaseUnits() {
        capability("units");
        UUID carton = api.unit("oic-carton");
        ResponseEntity<JsonNode> pack =
                api.post("/products/" + romper + "/units", Map.of("unit_id", carton, "factor", "6"), ADMIN);
        assertThat(pack.getStatusCode()).as("%s", pack.getBody()).isEqualTo(HttpStatus.CREATED);
        api.stockUp(hq, romper, "30");
        Map<String, Object> oneCarton = line(romper, "1");
        oneCarton.put("unit_id", carton);
        UUID id = placed(List.of(oneCarton));
        assertThat(kept(romper)).isEqualByComparingTo("6");

        Map<String, Object> twoCartons = line(romper, "2");
        twoCartons.put("unit_id", carton);
        ResponseEntity<JsonNode> bigger = change(id, List.of(twoCartons));
        assertThat(bigger.getStatusCode()).as("%s", bigger.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(bigger.getBody())).containsExactly("OIC-ROMPER x2 @60000");
        assertThat(kept(romper)).isEqualByComparingTo("12");
        assertKeptIsSound(romper);

        ResponseEntity<JsonNode> mixed = change(id, List.of(oneCarton, line(romper, "3")));
        assertThat(mixed.getStatusCode()).as("%s", mixed.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(mixed.getBody())).containsExactly("OIC-ROMPER x1 @60000", "OIC-ROMPER x3 @10000");
        assertThat(kept(romper)).isEqualByComparingTo("9");
        assertKeptIsSound(romper);

        assertThat(api.post("/orders/" + id + "/cancel", Map.of("reason", "Test reason"), ORDERS)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(kept(romper)).isEqualByComparingTo("0");
        assertKeptIsSound(romper);
    }

    /**
     * Issue #1654: a line in a pack keeps its unit and the price agreed while another item changes, with the pack switched off since
     * and with pack sizes turned off for the business. A new quantity of it is refused.
     */
    @Test
    void anAgreedPackStaysAPackAfterThePackOrPackSizesAreSwitchedOff() {
        capability("units");
        UUID carton = api.unit("oic-carton-off");
        ResponseEntity<JsonNode> pack =
                api.post("/products/" + romper + "/units", Map.of("unit_id", carton, "factor", "6"), ADMIN);
        assertThat(pack.getStatusCode()).as("%s", pack.getBody()).isEqualTo(HttpStatus.CREATED);
        api.stockUp(hq, romper, "30");
        api.stockUp(hq, bib, "10");
        Map<String, Object> twoCartons = line(romper, "2");
        twoCartons.put("unit_id", carton);
        UUID id = placed(List.of(twoCartons));
        Map<String, Object> agreed = new LinkedHashMap<>(twoCartons);
        agreed.put("unit_price_minor", 60_000);

        ResponseEntity<JsonNode> off = api.call(
                HttpMethod.PATCH,
                "/products/" + romper + "/units/" + carton,
                Map.of("active", false),
                ADMIN,
                "*",
                Map.of("If-Match", pack.getHeaders().getETag()));
        assertThat(off.getStatusCode()).as("%s", off.getBody()).isEqualTo(HttpStatus.OK);
        ResponseEntity<JsonNode> added = change(id, List.of(agreed, line(bib, "1")));
        assertThat(added.getStatusCode()).as("%s", added.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(added.getBody())).containsExactly("OIC-ROMPER x2 @60000", "OIC-BIB x1 @2500");

        capability("units", false);
        ResponseEntity<JsonNode> again = change(id, List.of(agreed, line(bib, "2")));
        assertThat(again.getStatusCode()).as("%s", again.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(again.getBody())).containsExactly("OIC-ROMPER x2 @60000", "OIC-BIB x2 @2500");
        assertThat(again.getBody().get("lines").get(0).get("unit_id").asString())
                .isEqualTo(carton.toString());
        assertThat(kept(romper)).isEqualByComparingTo("12");
        assertKeptIsSound(romper);

        Map<String, Object> threeCartons = line(romper, "3");
        threeCartons.put("unit_id", carton);
        assertThat(change(id, List.of(threeCartons, line(bib, "2"))).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    /**
     * With price lists, a line whose quantity changed finds its price break again, and so does a new line: the break and the
     * resolved price stored are those of the new quantity, never the ones agreed for the old one.
     */
    @Test
    void priceBreaksAreFoundAgainForANewQuantityAndForNewLines() {
        api.stockUp(hq, romper, "20");
        api.stockUp(hq, bib, "20");
        UUID buyer = buyerOnList(
                "Test Customer 05",
                List.of(
                        new Object[] {romper, "0", 9_000},
                        new Object[] {romper, "3", 8_000},
                        new Object[] {bib, "0", 2_200},
                        new Object[] {bib, "5", 2_000}));

        UUID id = placedAs(ORDERS, buyer, List.of(line(romper, "2")));
        assertThat(lines(api.get("/orders/" + id, ORDERS).getBody())).containsExactly("OIC-ROMPER x2 @9000");

        ResponseEntity<JsonNode> r = change(id, List.of(line(romper, "3"), line(bib, "5")));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(r.getBody())).containsExactly("OIC-ROMPER x3 @8000", "OIC-BIB x5 @2000");
        Map<String, Object> rompers = storedLine(id, romper);
        assertThat(rompers.get("price_source")).isEqualTo("list");
        assertThat((BigDecimal) rompers.get("price_break_min_qty")).isEqualByComparingTo("3");
        assertThat(((Number) rompers.get("resolved_unit_price_minor")).longValue())
                .isEqualTo(8_000);
        Map<String, Object> bibs = storedLine(id, bib);
        assertThat((BigDecimal) bibs.get("price_break_min_qty")).isEqualByComparingTo("5");
        assertThat(((Number) bibs.get("resolved_unit_price_minor")).longValue()).isEqualTo(2_000);

        // Back under the break, the romper is priced at the lower break again.
        ResponseEntity<JsonNode> back = change(id, List.of(line(romper, "2"), line(bib, "5")));
        assertThat(back.getStatusCode()).as("%s", back.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(back.getBody())).containsExactly("OIC-ROMPER x2 @9000", "OIC-BIB x5 @2000");
        assertThat((BigDecimal) storedLine(id, romper).get("price_break_min_qty"))
                .isEqualByComparingTo("0");
        assertKeptMatchesOpenOrders();
    }

    /**
     * With price lists on, a seller without retail.price.override who only changes a quantity and types no price is not refused:
     * nothing is sent for the price, the server prices the line from the customer's list and its quantity break, and charges
     * that. Sending the sell price the screen shows instead (what the screen did before the fix on #421) would be a change of
     * price against the list: refused without the permission, and without a reason when it is held. A new item at the sell
     * price sends nothing either and is charged the list price.
     */
    @Test
    void aNewQuantityWithNoPriceTypedIsChargedTheListPriceWithoutAnOverride() {
        api.stockUp(hq, romper, "20");
        api.stockUp(hq, bib, "20");
        UUID buyer = buyerOnList(
                "Test Customer 06",
                List.of(new Object[] {romper, "0", 9_000}, new Object[] {romper, "3", 8_000}, new Object[] {
                    bib, "0", 2_200
                }));
        UUID id = placedAs(ORDERS, buyer, List.of(line(romper, "2")));
        assertThat(lines(api.get("/orders/" + id, ORDERS).getBody())).containsExactly("OIC-ROMPER x2 @9000");
        String before = etag(id);

        // The sell price (10000) sent for the new quantity is a change of price against the list.
        List<Map<String, Object>> atSell = List.of(priced(romper, "3", 10_000, null));
        ResponseEntity<JsonNode> denied =
                change(id, atSell, ORDERS, "*", UUID.randomUUID().toString(), before);
        assertThat(denied.getStatusCode()).as("%s", denied.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<JsonNode> unexplained = change(
                id,
                atSell,
                ORDERS + ",retail.price.override",
                "*",
                UUID.randomUUID().toString(),
                before);
        assertThat(unexplained.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(unexplained)).isEqualTo("override_reason_required");
        assertThat(etag(id)).isEqualTo(before);

        // What the screen sends now: the quantity only, by a seller without the permission.
        ResponseEntity<JsonNode> r = change(
                id,
                List.of(line(romper, "3"), line(bib, "1")),
                ORDERS,
                "*",
                UUID.randomUUID().toString(),
                before);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(r.getBody())).containsExactly("OIC-ROMPER x3 @8000", "OIC-BIB x1 @2200");
        Map<String, Object> rompers = storedLine(id, romper);
        assertThat(rompers.get("price_source")).isEqualTo("list");
        assertThat((BigDecimal) rompers.get("price_break_min_qty")).isEqualByComparingTo("3");
        assertThat(rompers.get("overridden_by")).isNull();
        assertThat(storedLine(id, bib).get("price_source")).isEqualTo("list");
        assertThat(kept(romper)).isEqualByComparingTo("3");
        assertKeptMatchesOpenOrders();
    }

    /**
     * A price changed when the order was taken stays that person's override while the line is left as it was, even when someone
     * without the permission changes other items. Its quantity raised at the same price is a new override: refused without
     * retail.price.override, refused without a reason, and once allowed it is credited to the person who changed it now.
     */
    @Test
    void anOverrideWhoseQuantityRisesNeedsThePermissionAndAReasonAgain() {
        api.stockUp(hq, cap, "10");
        api.stockUp(hq, bib, "10");
        capability("price_lists");
        String taker = "Test regular customer price";
        UUID id = placedAs(ORDERS + ",retail.price.override", null, List.of(priced(cap, "1", 3_500, taker)));
        RetailTestSupport colleague = new RetailTestSupport(http, t);

        ResponseEntity<JsonNode> other =
                changeAs(colleague, id, List.of(priced(cap, "1", 3_500, null), line(bib, "1")), ORDERS);
        assertThat(other.getStatusCode()).as("%s", other.getBody()).isEqualTo(HttpStatus.OK);
        Map<String, Object> agreed = storedLine(id, cap);
        assertThat(agreed.get("price_source")).isEqualTo("override");
        assertThat(agreed.get("price_override_reason")).isEqualTo(taker);
        assertThat(agreed.get("overridden_by")).isEqualTo(api.userId());

        List<Map<String, Object>> rise = List.of(priced(cap, "2", 3_500, null), line(bib, "1"));
        ResponseEntity<JsonNode> denied = changeAs(colleague, id, rise, ORDERS);
        assertThat(denied.getStatusCode()).as("%s", denied.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<JsonNode> unexplained = changeAs(colleague, id, rise, ORDERS + ",retail.price.override");
        assertThat(unexplained.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(unexplained)).isEqualTo("override_reason_required");
        assertThat(kept(cap)).isEqualByComparingTo("1");

        String why = "Test two at the regular price";
        ResponseEntity<JsonNode> allowed = changeAs(
                colleague,
                id,
                List.of(priced(cap, "2", 3_500, why), line(bib, "1")),
                ORDERS + ",retail.price.override");
        assertThat(allowed.getStatusCode()).as("%s", allowed.getBody()).isEqualTo(HttpStatus.OK);
        Map<String, Object> now = storedLine(id, cap);
        assertThat(now.get("price_source")).isEqualTo("override");
        assertThat(now.get("price_override_reason")).isEqualTo(why);
        assertThat(now.get("overridden_by")).isEqualTo(colleague.userId());
        assertThat(kept(cap)).isEqualByComparingTo("2");

        // Without a price, a new quantity takes today's price and is no override at all.
        ResponseEntity<JsonNode> plain = changeAs(colleague, id, List.of(line(cap, "3"), line(bib, "1")), ORDERS);
        assertThat(plain.getStatusCode()).as("%s", plain.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(storedLine(id, cap).get("price_source")).isNotEqualTo("override");
        assertThat(((Number) storedLine(id, cap).get("unit_price_minor")).longValue())
                .isEqualTo(4_000);
        assertKeptMatchesOpenOrders();
    }

    /**
     * Over a run of changes to two orders for the same item (smaller, larger, the item taken off and put back, a cancel and a
     * delivery), what is given back never exceeds what was kept: the kept quantity is never below zero, never above the shelf,
     * and always what the open orders hold, ending at zero.
     */
    @Test
    void whatIsGivenBackNeverExceedsWhatWasKept() {
        api.stockUp(hq, romper, "10");
        api.stockUp(hq, cap, "10");
        UUID a = placed(List.of(line(romper, "3")));
        UUID b = placed(List.of(line(romper, "2"), line(cap, "1")));
        assertKeptIsSound(romper);
        List<UUID> orders = List.of(a, b, a, a, b);
        List<List<Map<String, Object>>> changes = List.of(
                List.of(line(romper, "1")),
                List.of(line(romper, "4"), line(cap, "1")),
                List.of(line(cap, "2")),
                List.of(line(cap, "1"), line(romper, "5")),
                List.of(line(cap, "3")));
        for (int i = 0; i < orders.size(); i++) {
            ResponseEntity<JsonNode> r = change(orders.get(i), changes.get(i));
            assertThat(r.getStatusCode()).as("step %s: %s", i, r.getBody()).isEqualTo(HttpStatus.OK);
            assertKeptIsSound(romper);
            assertKeptIsSound(cap);
        }
        assertThat(kept(romper)).isEqualByComparingTo("5");
        assertThat(kept(cap)).isEqualByComparingTo("4");
        assertThat(api.post("/orders/" + b + "/cancel", Map.of("reason", "Test reason"), ORDERS)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        ResponseEntity<JsonNode> done = api.postKeyed(
                "/orders/" + a + "/deliver",
                Map.of("payment_method", "cash"),
                ORDERS,
                "*",
                UUID.randomUUID().toString());
        assertThat(done.getStatusCode()).as("%s", done.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(kept(romper)).isEqualByComparingTo("0");
        assertThat(kept(cap)).isEqualByComparingTo("0");
        assertThat(shelf(romper)).isEqualByComparingTo("5");
        assertThat(shelf(cap)).isEqualByComparingTo("9");
        assertKeptMatchesOpenOrders();
    }

    // ---- a price agreed that the list lost, and line numbers -------------------------------------------

    /**
     * Issue #1656: a strict list that has no price any more for an item at a price agreed stops neither a change of the other
     * items nor the delivery, and the sale has the price agreed. A new quantity and a new line of that item are refused, also at a
     * typed price.
     */
    @Test
    void aStrictListThatLostAnAgreedPriceStopsNeitherAChangeNorTheDelivery() {
        api.stockUp(hq, romper, "20");
        api.stockUp(hq, bib, "20");
        api.stockUp(hq, cap, "20");
        // The cap is agreed at what is also its retail price.
        UUID buyer = buyerOnList(
                "Test Customer 07",
                true,
                List.of(new Object[] {romper, "0", 9_000}, new Object[] {cap, "0", 4_000}, new Object[] {bib, "0", 2_200
                }));
        UUID id = placedAs(ORDERS, buyer, List.of(line(romper, "2"), line(cap, "1")));
        losePrices(romper);
        losePrices(cap);

        ResponseEntity<JsonNode> added = change(
                id, List.of(numbered(1, line(romper, "2")), numbered(2, line(cap, "1")), numbered(0, line(bib, "1"))));
        assertThat(added.getStatusCode()).as("%s", added.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(added.getBody()))
                .containsExactly("OIC-ROMPER x2 @9000", "OIC-CAP x1 @4000", "OIC-BIB x1 @2200");
        assertThat(storedLine(id, romper).get("price_source")).isEqualTo("list");

        String before = etag(id);
        String override = ORDERS + ",retail.price.override";
        Map<String, Object> cap1 = numbered(2, line(cap, "1"));
        for (List<Map<String, Object>> refused : List.of(
                List.of(numbered(1, line(romper, "3")), cap1),
                List.of(numbered(1, priced(romper, "3", 9_000, "Test regular customer price")), cap1),
                List.of(numbered(1, line(romper, "2")), cap1, numbered(0, line(romper, "2"))),
                List.of(numbered(0, line(romper, "2")), cap1),
                List.of(line(romper, "3"), line(cap, "1")))) {
            ResponseEntity<JsonNode> r =
                    change(id, refused, override, "*", UUID.randomUUID().toString(), before);
            assertThat(r.getStatusCode())
                    .as("%s: %s", refused, r.getBody())
                    .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
            assertThat(code(r)).isEqualTo("no_price_in_list");
        }
        assertThat(etag(id)).isEqualTo(before);
        assertKeptMatchesOpenOrders();

        JsonNode sale = saleOf(id);
        assertThat(sale.get("total_minor").asLong()).isEqualTo(24_200);
        List<String> sold = new ArrayList<>();
        sale.get("lines")
                .forEach(l -> sold.add(l.get("unit_price_minor").asLong() + " "
                        + l.get("price").get("source").asString()));
        assertThat(sold).containsExactly("9000 order_agreed", "4000 order_agreed", "2200 list");
        assertThat(kept(romper)).isEqualByComparingTo("0");
        assertKeptMatchesOpenOrders();
    }

    /**
     * Issues #1656 and #1657: with pack sizes turned off and price lists on, a line agreed on a list in a pack keeps its pack, its
     * price and how that was chosen; also once a strict list has no price for the single unit, and the sale has the same total.
     */
    @Test
    void aPackAgreedOnAStrictListIsKeptAndDeliveredWithPackSizesOff() {
        capability("units");
        UUID carton = api.unit("oic-carton-strict");
        ResponseEntity<JsonNode> pack =
                api.post("/products/" + romper + "/units", Map.of("unit_id", carton, "factor", "6"), ADMIN);
        assertThat(pack.getStatusCode()).as("%s", pack.getBody()).isEqualTo(HttpStatus.CREATED);
        api.stockUp(hq, romper, "30");
        api.stockUp(hq, bib, "10");
        UUID buyer = buyerOnList(
                "Test Customer 08", true, List.of(new Object[] {romper, "0", 9_000}, new Object[] {bib, "0", 2_200}));
        Map<String, Object> twoCartons = line(romper, "2");
        twoCartons.put("unit_id", carton);
        UUID id = placedAs(ORDERS, buyer, List.of(twoCartons));
        Map<String, Object> agreed = storedLine(id, romper);
        assertThat(agreed.get("price_source")).isEqualTo("list");

        capability("units", false);
        for (String bibs : List.of("1", "2")) {
            ResponseEntity<JsonNode> r =
                    change(id, List.of(numbered(1, twoCartons), numbered("1".equals(bibs) ? 0 : 2, line(bib, bibs))));
            assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
            assertThat(lines(r.getBody())).containsExactly("OIC-ROMPER x2 @54000", "OIC-BIB x" + bibs + " @2200");
            assertThat(r.getBody().get("lines").get(0).get("unit_id").asString())
                    .isEqualTo(carton.toString());
            assertThat(storedLine(id, romper)).isEqualTo(agreed);
            // The second time round the list has no price for the romper any more.
            if ("1".equals(bibs)) {
                losePrices(romper);
            }
        }
        assertThat(kept(romper)).isEqualByComparingTo("12");
        assertKeptIsSound(romper);

        JsonNode sale = saleOf(id);
        assertThat(sale.get("total_minor").asLong()).isEqualTo(112_400);
        assertThat(sale.get("lines").get(0).get("unit_price_minor").asLong()).isEqualTo(9_000);
        assertThat(sale.get("lines").get(0).get("price").get("source").asString())
                .isEqualTo("order_agreed");
        assertThat(kept(romper)).isEqualByComparingTo("0");
    }

    /** What Controls counts as discounts, each as its value and its sale. */
    List<String> discounts() {
        List<String> out = new ArrayList<>();
        ResponseEntity<JsonNode> r = api.get("/controls/records?metric=discounts", ADMIN + ",retail.controls.read");
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        r.getBody()
                .get("items")
                .forEach(d -> out.add(
                        d.get("value_minor").asLong() + " " + d.get("sale_no").asString()));
        return out;
    }

    /**
     * Issue #1660: the discount of a price changed on an order is measured from the list price it was changed from, also when the
     * list, strict or not, has no price for the item by the day of delivery. List price 9,000, typed 8,500, retail 10,000.
     */
    @Test
    void theDiscountOfAChangedPriceIsMeasuredFromTheListPriceOfTheOrder() {
        api.stockUp(hq, cap, "20");
        List<String> expected = new ArrayList<>();
        for (boolean strict : List.of(true, false)) {
            UUID item = api.product("OIC-LOST-" + strict, 6_000, 10_000);
            api.stockUp(hq, item, "5");
            UUID buyer = buyerOnList(
                    "Test Customer " + (strict ? "31" : "32"),
                    strict,
                    List.of(new Object[] {item, "0", 9_000}, new Object[] {cap, "0", 3_500}));
            UUID id = placedAs(
                    ORDERS + ",retail.price.override",
                    buyer,
                    List.of(priced(item, "2", 8_500, "Test regular customer price"), line(cap, "1")));
            losePrices(item);
            // A change of the other items leaves what the line keeps as it is.
            ResponseEntity<JsonNode> changed = change(
                    id,
                    List.of(numbered(1, line(item, "2")), numbered(2, line(cap, "1")), numbered(0, line(cap, "1"))));
            assertThat(changed.getStatusCode()).as("%s", changed.getBody()).isEqualTo(HttpStatus.OK);

            JsonNode sale = saleOf(id);
            assertThat(sale.get("total_minor").asLong()).isEqualTo(24_000);
            JsonNode line = sale.get("lines").get(0);
            assertThat(line.get("unit_price_minor").asLong()).isEqualTo(8_500);
            JsonNode price = line.get("price");
            assertThat(price.get("source").asString()).isEqualTo("override");
            assertThat(price.get("resolved_unit_price_minor").asLong()).isEqualTo(9_000);
            assertThat(price.get("price_list").asString()).startsWith("Test Wholesale");
            assertThat(price.get("override_reason").asString()).isEqualTo("Test regular customer price");
            expected.add("1000 " + sale.get("sale_no").asString());
        }
        assertThat(discounts()).containsExactlyInAnyOrderElementsOf(expected);
        assertKeptMatchesOpenOrders();
    }

    /**
     * Issue #1660: the same for a line ordered in a package and delivered with pack sizes off. The sale is in single units, so the
     * price it was changed from is per single unit too.
     */
    @Test
    void aChangedPackagePriceIsMeasuredPerSingleUnitWithPackSizesOff() {
        capability("units");
        UUID carton = api.unit("oic-carton-changed");
        ResponseEntity<JsonNode> pack =
                api.post("/products/" + romper + "/units", Map.of("unit_id", carton, "factor", "6"), ADMIN);
        assertThat(pack.getStatusCode()).as("%s", pack.getBody()).isEqualTo(HttpStatus.CREATED);
        api.stockUp(hq, romper, "30");
        UUID buyer = buyerOnList("Test Customer 33", true, List.of(new Object[][] {{romper, "0", 9_000}}));
        Map<String, Object> twoCartons = priced(romper, "2", 51_000, "Test regular customer price");
        twoCartons.put("unit_id", carton);
        UUID id = placedAs(ORDERS + ",retail.price.override", buyer, List.of(twoCartons));
        losePrices(romper);
        capability("units", false);

        JsonNode sale = saleOf(id);
        assertThat(sale.get("total_minor").asLong()).isEqualTo(102_000);
        JsonNode line = sale.get("lines").get(0);
        assertThat(line.get("unit_price_minor").asLong()).isEqualTo(8_500);
        assertThat(line.get("price").get("source").asString()).isEqualTo("override");
        assertThat(line.get("price").get("resolved_unit_price_minor").asLong()).isEqualTo(9_000);
        assertThat(discounts()).containsExactly("6000 " + sale.get("sale_no").asString());
    }

    /**
     * Issue #1660: an item the list gives for nothing, and one a person gave for nothing, stay agreed at 0 once a strict list has no
     * price for them: the order changes and is delivered. An item nobody had priced yet is refused as before.
     */
    @Test
    void aPriceOfNothingThatWasAgreedIsDeliveredAndOneNotPricedYetIsRefused() {
        api.stockUp(hq, romper, "20");
        api.stockUp(hq, bib, "20");
        api.stockUp(hq, cap, "20");
        UUID buyer = buyerOnList(
                "Test Customer 34",
                true,
                List.of(new Object[] {romper, "0", 9_000}, new Object[] {cap, "0", 0}, new Object[] {bib, "0", 2_200}));
        UUID id = placedAs(
                ORDERS + ",retail.price.override,retail.price.below_cost",
                buyer,
                List.of(line(cap, "1"), priced(bib, "1", 0, "Test gift to a customer"), line(romper, "1")));
        losePrices(cap);
        losePrices(bib);
        ResponseEntity<JsonNode> changed = change(
                id, List.of(numbered(1, line(cap, "1")), numbered(2, line(bib, "1")), numbered(3, line(romper, "2"))));
        assertThat(changed.getStatusCode()).as("%s", changed.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(changed.getBody())).containsExactly("OIC-CAP x1 @0", "OIC-BIB x1 @0", "OIC-ROMPER x2 @9000");
        JsonNode sale = saleOf(id);
        assertThat(sale.get("total_minor").asLong()).isEqualTo(18_000);
        List<String> sold = new ArrayList<>();
        sale.get("lines")
                .forEach(l -> sold.add(l.get("unit_price_minor").asLong() + " "
                        + l.get("price").get("source").asString() + " "
                        + l.get("price").get("resolved_unit_price_minor").asLong()));
        assertThat(sold).containsExactly("0 order_agreed 4000", "0 override 2200", "9000 list 9000");

        // Not priced yet: the item's own price is 0 and the list, not strict when the order was taken, has none.
        UUID unpriced = api.product("OIC-UNPRICED", 1_000, 0);
        api.stockUp(hq, unpriced, "5");
        UUID other = buyerOnList("Test Customer 35", false, List.of(new Object[][] {{romper, "0", 9_000}}));
        UUID waiting = placedAs(ORDERS + ",retail.price.below_cost", other, List.of(line(unpriced, "1")));
        assertThat(storedLine(waiting, unpriced).get("price_source")).isEqualTo("retail");
        TestDatabase.owner()
                .sql("UPDATE retail_price_lists SET strict = true WHERE tenant_id = ?")
                .params(t.tenantId())
                .update();
        ResponseEntity<JsonNode> refused = api.postKeyed(
                "/orders/" + waiting + "/deliver",
                Map.of("payment_method", "cash"),
                ORDERS,
                "*",
                UUID.randomUUID().toString());
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(refused)).isEqualTo("no_price_in_list");
    }

    /** Issue #1660: an order with a changed price that a strict list lost is delivered on credit, whole and with part paid. */
    @Test
    void anOrderWithAPriceTheListLostIsDeliveredOnCreditAndWithPartPaid() {
        api.stockUp(hq, romper, "20");
        UUID buyer = buyerOnList("Test Customer 36", true, List.of(new Object[][] {{romper, "0", 9_000}}));
        List<UUID> ids = new ArrayList<>();
        for (int i = 0; i < 2; i++) {
            ids.add(placedAs(
                    ORDERS + ",retail.price.override",
                    buyer,
                    List.of(line(romper, "1"), priced(romper, "1", 8_500, "Test regular customer price"))));
        }
        losePrices(romper);
        for (UUID id : ids) {
            boolean part = id.equals(ids.getLast());
            Map<String, Object> pay = new LinkedHashMap<>();
            pay.put("payment_method", "credit");
            if (part) {
                pay.put("paid_now_minor", 5_000);
                pay.put("paid_now_method", "cash");
            }
            ResponseEntity<JsonNode> done = api.postKeyed(
                    "/orders/" + id + "/deliver",
                    pay,
                    ORDERS,
                    "*",
                    UUID.randomUUID().toString());
            assertThat(done.getStatusCode()).as("%s", done.getBody()).isEqualTo(HttpStatus.OK);
            assertThat(done.getBody().get("owed_minor").asLong()).isEqualTo(part ? 12_500 : 17_500);
            JsonNode lines = api.get("/sales/" + done.getBody().get("sale_id").asString(), ADMIN)
                    .getBody()
                    .get("lines");
            assertThat(lines.get(0).get("price").get("source").asString()).isEqualTo("order_agreed");
            assertThat(lines.get(1).get("price").get("source").asString()).isEqualTo("override");
            assertThat(lines.get(1)
                            .get("price")
                            .get("resolved_unit_price_minor")
                            .asLong())
                    .isEqualTo(9_000);
        }
        assertThat(kept(romper)).isEqualByComparingTo("0");
    }

    /**
     * Issue #1657: a line sent with a number is matched to that line of the order only, and a new line to none. The order has 1 at
     * 9,000 and 2 at 8,500 of one item, and today's price is 10,000.
     */
    @Test
    void aLineIsMatchedByItsNumberAndANewLineNeverTakesAnAgreedPrice() {
        api.stockUp(hq, romper, "40");
        UUID buyer = buyerOnList(
                "Test Customer 09", List.of(new Object[] {romper, "0", 9_000}, new Object[] {romper, "2", 8_500}));
        List<Map<String, Object>> taken = List.of(line(romper, "1"), line(romper, "2"));
        UUID a = placedAs(ORDERS, buyer, taken);
        UUID b = placedAs(ORDERS, buyer, taken);
        UUID c = placedAs(ORDERS, buyer, taken);
        assertThat(lines(api.get("/orders/" + a, ORDERS).getBody()))
                .containsExactly("OIC-ROMPER x1 @9000", "OIC-ROMPER x2 @8500");
        losePrices(romper);

        // The first line made 2 is not the second one, at its price neither: that is a price typed.
        String before = etag(a);
        ResponseEntity<JsonNode> typed = change(
                a,
                List.of(numbered(1, priced(romper, "2", 8_500, null)), numbered(2, line(romper, "2"))),
                ORDERS,
                "*",
                UUID.randomUUID().toString(),
                before);
        assertThat(typed.getStatusCode()).as("%s", typed.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<JsonNode> larger =
                change(a, List.of(numbered(1, line(romper, "2")), numbered(2, line(romper, "2"))));
        assertThat(larger.getStatusCode()).as("%s", larger.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(lines(larger.getBody())).containsExactly("OIC-ROMPER x2 @10000", "OIC-ROMPER x2 @8500");

        // Taken off and added again, the item is at today's price; so is a line with no number beside a numbered one.
        ResponseEntity<JsonNode> again =
                change(a, List.of(numbered(2, line(romper, "2")), numbered(0, line(romper, "1"))));
        assertThat(lines(again.getBody())).containsExactly("OIC-ROMPER x2 @8500", "OIC-ROMPER x1 @10000");
        ResponseEntity<JsonNode> beside = change(b, List.of(numbered(1, line(romper, "1")), line(romper, "2")));
        assertThat(lines(beside.getBody())).containsExactly("OIC-ROMPER x1 @9000", "OIC-ROMPER x2 @10000");
        ResponseEntity<JsonNode> allNew =
                change(c, List.of(numbered(0, line(romper, "1")), numbered(0, line(romper, "2"))));
        assertThat(lines(allNew.getBody())).containsExactly("OIC-ROMPER x1 @10000", "OIC-ROMPER x2 @10000");
        assertKeptMatchesOpenOrders();
    }

    /** Issue #1657: a number that is not on the order, one sent twice and one below 0 are refused, and nothing changes. */
    @Test
    void aLineNumberNotOnTheOrderOrSentTwiceIsRefused() {
        api.stockUp(hq, romper, "10");
        UUID id = placed(List.of(line(romper, "1"), line(romper, "2")));
        String before = etag(id);
        Map<String, Map<String, Object>> wrong = Map.of(
                "unknown_line", numbered(3, line(romper, "2")),
                "duplicate", numbered(1, line(romper, "2")),
                "lines[1].line_no", numbered(-1, line(romper, "2")));
        wrong.forEach((words, second) -> {
            ResponseEntity<JsonNode> r = change(id, List.of(numbered(1, line(romper, "1")), second));
            assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
            assertThat(code(r)).isEqualTo("validation_failed");
            assertThat(r.getBody().toString()).contains(words);
        });
        assertThat(etag(id)).isEqualTo(before);
        assertThat(kept(romper)).isEqualByComparingTo("3");
        assertKeptMatchesOpenOrders();
    }

    // ---- issue #1820: a sale from an order keeps the price list its price was agreed at ------------------------

    /** The list the sale line of {@code product} names, or null for none. */
    String listOnSale(JsonNode sale, UUID product) {
        for (JsonNode l : sale.get("lines")) {
            if (l.get("product_id").asString().equals(product.toString())) {
                JsonNode list = l.get("price").get("price_list_id");
                return list == null || list.isNull() ? null : list.asString();
            }
        }
        throw new AssertionError("The sale has no line of " + product);
    }

    String listOf(UUID buyer) {
        return TestDatabase.owner()
                .sql("SELECT price_list_id FROM retail_customers WHERE id = ?")
                .params(buyer)
                .query(UUID.class)
                .single()
                .toString();
    }

    /** Puts an item on a list after an order was taken. */
    void addPrice(String list, UUID product, long price) {
        ResponseEntity<JsonNode> added = api.post(
                "/price-lists/" + list + "/items",
                Map.of(
                        "product_id",
                        product,
                        "unit_id",
                        api.get("/products/" + product, ADMIN)
                                .getBody()
                                .get("unit_id")
                                .asString(),
                        "price_minor",
                        price),
                PRICES);
        assertThat(added.getStatusCode()).as("%s", added.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    /** Agreed at the list, which has no price for the item on the day of delivery: the sale still names that list. */
    @Test
    void aSaleOfAnOrderKeepsTheListItsPriceWasAgreedAtWhenTheItemLeftIt() {
        api.stockUp(hq, romper, "20");
        api.stockUp(hq, cap, "20");
        UUID buyer = buyerOnList(
                "Test Customer 51", List.of(new Object[] {romper, "2", 9_000}, new Object[] {cap, "0", 3_500}));
        String list = listOf(buyer);
        UUID id = placedAs(ORDERS, buyer, List.of(line(romper, "3"), line(cap, "1")));
        losePrices(romper);
        JsonNode sale = saleOf(id);
        JsonNode price = sale.get("lines").get(0).get("price");
        assertThat(price.get("source").asString()).isEqualTo("order_agreed");
        assertThat(listOnSale(sale, romper)).isEqualTo(list);
        // The break it was agreed at goes with the list.
        assertThat(price.get("break_min_qty").asString()).isEqualTo("2.000");
        assertThat(sale.get("lines").get(0).get("unit_price_minor").asLong()).isEqualTo(9_000);
        // One that the list still prices the same is an ordinary line of it.
        assertThat(sale.get("lines").get(1).get("price").get("source").asString())
                .isEqualTo("list");
        assertThat(listOnSale(sale, cap)).isEqualTo(list);
    }

    /** As above, when it is the customer who left the list. */
    @Test
    void aSaleOfAnOrderKeepsTheListWhenTheCustomerLeftIt() {
        api.stockUp(hq, romper, "20");
        UUID buyer = buyerOnList("Test Customer 52", List.of(new Object[][] {{romper, "0", 9_000}}));
        String list = listOf(buyer);
        UUID id = placedAs(ORDERS, buyer, List.of(line(romper, "1")));
        TestDatabase.owner()
                .sql("UPDATE retail_customers SET price_list_id = NULL WHERE id = ?")
                .params(buyer)
                .update();
        assertThat(listOnSale(saleOf(id), romper)).isEqualTo(list);
    }

    /** Agreed at the normal price, and on the customer's list since, at another price or the very same: no list is named. */
    @Test
    void aSaleOfAnOrderAgreedAtTheNormalPriceNamesNoListWhenTheItemJoinedOneSince() {
        api.stockUp(hq, romper, "20");
        api.stockUp(hq, cap, "20");
        api.stockUp(hq, bib, "20");
        UUID buyer = buyerOnList("Test Customer 53", List.of(new Object[][] {{bib, "0", 2_200}}));
        String list = listOf(buyer);
        UUID id = placedAs(ORDERS, buyer, List.of(line(romper, "1"), line(cap, "1"), line(bib, "1")));
        assertThat(storedLine(id, romper).get("price_source")).isEqualTo("retail");
        long normal = ((Number) storedLine(id, cap).get("unit_price_minor")).longValue();
        addPrice(list, romper, 9_000);
        addPrice(list, cap, normal);
        JsonNode sale = saleOf(id);
        assertThat(listOnSale(sale, romper)).isNull();
        assertThat(listOnSale(sale, cap)).isNull();
        assertThat(listOnSale(sale, bib)).isEqualTo(list);
        assertThat(sale.get("lines").get(0).get("unit_price_minor").asLong()).isEqualTo(10_000);
        assertThat(sale.get("lines").get(1).get("unit_price_minor").asLong()).isEqualTo(normal);
    }

    /** A price changed by hand on the order keeps its list, and a line whose order changed since keeps the list it was agreed at. */
    @Test
    void aPriceChangedByHandAndALineLeftInAChangedOrderKeepTheirList() {
        api.stockUp(hq, romper, "20");
        api.stockUp(hq, cap, "20");
        api.stockUp(hq, bib, "20");
        UUID buyer = buyerOnList(
                "Test Customer 54", List.of(new Object[] {romper, "0", 9_000}, new Object[] {cap, "0", 3_500}));
        String list = listOf(buyer);
        UUID id = placedAs(
                ORDERS + ",retail.price.override",
                buyer,
                List.of(priced(romper, "1", 8_500, "Test regular customer price"), line(cap, "1")));
        losePrices(romper);
        losePrices(cap);
        ResponseEntity<JsonNode> changed = change(
                id, List.of(numbered(1, line(romper, "1")), numbered(2, line(cap, "1")), numbered(0, line(bib, "1"))));
        assertThat(changed.getStatusCode()).as("%s", changed.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode sale = saleOf(id);
        assertThat(sale.get("lines").get(0).get("price").get("source").asString())
                .isEqualTo("override");
        assertThat(listOnSale(sale, romper)).isEqualTo(list);
        assertThat(listOnSale(sale, cap)).isEqualTo(list);
    }

    /** With price lists switched off since, the sale still says which list the price was agreed at. */
    @Test
    void aSaleOfAnOrderKeepsItsListWhenPriceListsWereSwitchedOffSince() {
        api.stockUp(hq, romper, "20");
        api.stockUp(hq, cap, "20");
        UUID buyer = buyerOnList("Test Customer 55", List.of(new Object[][] {{romper, "0", 9_000}}));
        String list = listOf(buyer);
        UUID id = placedAs(ORDERS, buyer, List.of(line(romper, "1"), line(cap, "1")));
        capability("price_lists", false);
        UUID sale = UUID.fromString(saleOf(id).get("id").asString());
        assertThat(TestDatabase.owner()
                        .sql("SELECT coalesce(price_list_id::text, 'none') FROM retail_sale_lines WHERE sale_id = ?"
                                + " ORDER BY line_no")
                        .params(sale)
                        .query(String.class)
                        .list())
                .containsExactly(list, "none");
    }
}
