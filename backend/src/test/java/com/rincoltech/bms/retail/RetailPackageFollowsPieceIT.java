package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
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
import tools.jackson.databind.json.JsonMapper;

/**
 * A package with no price of its own in a price list follows the price of the single unit (issue #1621, ADR-246, FR-RET-36):
 * the cases shared with the phone (fixtures/retail/package-follows-piece-1621.json), and what a sale at such a price keeps, is
 * refunded at, is judged by, and what one brings that was made with no network. Every name and amount is invented.
 */
class RetailPackageFollowsPieceIT extends IntegrationTest {

    static final String SETTINGS = "core.settings.manage";
    static final String OWNER = ADMIN + ",retail.pricelist.manage,retail.pricelist.use,retail.price.override";
    static final String SELLER = RetailTestSupport.SALES + ",retail.pricelist.use";
    static final long PIECE = 6_000;

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID category;
    UUID piece;
    UUID roll;
    LocalDate today;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-package-follows", false, true);
        api = new RetailTestSupport(http, t);
        put("/settings/capabilities", SETTINGS, Map.of("price_lists", true, "units", true, "returns", true));
        category = api.category("Test Cables");
        piece = api.unit("test-piece");
        roll = api.unit("test-roll");
        today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
    }

    // ---- helpers ---------------------------------------------------------------------------

    static Instant laterOf(Instant a, Instant b) {
        return a.isAfter(b) ? a : b;
    }

    static Map<String, Object> body(Object... pairs) {
        Map<String, Object> b = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            if (pairs[i + 1] != null) {
                b.put((String) pairs[i], pairs[i + 1]);
            }
        }
        return b;
    }

    void put(String path, String perms, Object body) {
        String etag = api.get(path, perms).getHeaders().getETag();
        ResponseEntity<JsonNode> r =
                api.call(HttpMethod.PUT, path, body, perms, "*", etag == null ? Map.of() : Map.of("If-Match", etag));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
    }

    static JsonNode created(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return r.getBody();
    }

    /** An item sold by the piece at 6,000 and by the roll, with stock. */
    UUID cable(String name, long cost, String size, Long rollRetail) {
        return cable(name, cost, size, rollRetail, PIECE);
    }

    /** {@code retail}: the selling price of the piece; 0 while nobody has set one. */
    UUID cable(String name, long cost, String size, Long rollRetail, long retail) {
        UUID id = RetailTestSupport.id(api.post(
                "/products",
                body(
                        "description",
                        name,
                        "category_id",
                        category,
                        "unit_id",
                        piece,
                        "cost_minor",
                        cost,
                        "sell_minor",
                        retail),
                ADMIN));
        created(api.post(
                "/products/" + id + "/units",
                body("unit_id", roll, "factor", size, "purpose", "both", "sell_minor", rollRetail),
                ADMIN));
        api.stockUp(t.headOffice(), id, "5000");
        return id;
    }

    UUID list(String name, boolean strict) {
        return RetailTestSupport.id(api.post("/price-lists", Map.of("name", name, "strict", strict), OWNER));
    }

    void price(UUID list, UUID product, UUID unit, String min, long minor, int fromDay) {
        created(api.post(
                "/price-lists/" + list + "/items",
                body(
                        "product_id",
                        product,
                        "unit_id",
                        unit,
                        "min_qty",
                        min,
                        "price_minor",
                        minor,
                        "valid_from",
                        today.plusDays(fromDay).toString()),
                OWNER));
    }

    void price(UUID list, UUID product, UUID unit, long minor) {
        price(list, product, unit, "0", minor, 0);
    }

    void resize(UUID product, String size) {
        String version = null;
        for (JsonNode p : api.get("/products/" + product, ADMIN).getBody().get("packs")) {
            if (p.get("unit_id").asString().equals(roll.toString())) {
                version = p.get("version").asString();
            }
        }
        ResponseEntity<JsonNode> r = api.call(
                HttpMethod.PATCH,
                "/products/" + product + "/units/" + roll,
                Map.of("factor", size, "active", true),
                ADMIN,
                "*",
                Map.of("If-Match", String.valueOf(version)));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
    }

    JsonNode resolved(UUID list, List<Map<String, Object>> lines) {
        ResponseEntity<JsonNode> r = api.post(
                "/prices/resolve", body("branch_id", t.headOffice(), "price_list_id", list, "lines", lines), SELLER);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody().get("lines");
    }

    ResponseEntity<JsonNode> sell(UUID list, UUID product, String qty, String perms, Object... more) {
        Map<String, Object> b = body(
                "branch_id",
                t.headOffice(),
                "payment_method",
                "cash",
                "price_list_id",
                list,
                "lines",
                List.of(body("product_id", product, "unit_id", roll, "qty", qty)));
        b.putAll(body(more));
        return api.postKeyed("/sales", b, perms, "*", UUID.randomUUID().toString());
    }

    /** One roll sold with no network half an hour ago at {@code minor}, by the prices the phone had an hour before. */
    ResponseEntity<JsonNode> soldOffline(UUID list, UUID product, long minor, String perms) {
        // Never before today, when the prices of the list start: just after midnight half an hour ago is yesterday.
        Instant midnight = today.atStartOfDay(BusinessClock.DEFAULT_ZONE).toInstant();
        return soldOffline(list, product, minor, perms, laterOf(Instant.now().minus(Duration.ofMinutes(30)), midnight));
    }

    ResponseEntity<JsonNode> soldOffline(UUID list, UUID product, long minor, String perms, Instant at) {
        Instant midnight = today.atStartOfDay(BusinessClock.DEFAULT_ZONE).toInstant();
        return sell(
                list,
                product,
                "1",
                perms,
                "lines",
                List.of(body("product_id", product, "unit_id", roll, "qty", "1", "unit_price_minor", minor)),
                "client_sale_id",
                UUID.randomUUID(),
                "occurred_at",
                at.toString(),
                "recorded_offline",
                true,
                "prices_as_of",
                laterOf(at.minus(Duration.ofHours(1)), midnight).toString());
    }

    /** What the server says of a sale kept on a phone, which it always records at the price charged. */
    static List<String> clashes(ResponseEntity<JsonNode> sale, long charged) {
        assertThat(created(sale).get("total_minor").asLong()).isEqualTo(charged);
        List<String> kinds = new ArrayList<>();
        sale.getBody()
                .get("device")
                .get("clashes")
                .forEach(c -> kinds.add(c.get("kind").asString()));
        return kinds;
    }

    static String text(JsonNode n, String field) {
        return n.hasNonNull(field) ? n.get(field).asString() : null;
    }

    // ---- the shared cases ------------------------------------------------------------------

    @Test
    void whatAPackageCostsIsTheSameHereAndOnThePhone() {
        JsonNode cases = JsonMapper.builder()
                .build()
                .readTree(Path.of("../fixtures/retail/package-follows-piece-1621.json")
                        .toFile())
                .get("cases");
        assertThat(cases.size()).isGreaterThan(15);
        int n = 0;
        for (JsonNode c : cases) {
            String name = c.get("name").asString();
            UUID product = cable(
                    "Test cable " + n,
                    1,
                    c.has("size") ? c.get("size").asString() : "100",
                    c.has("roll_retail") ? c.get("roll_retail").asLong() : null,
                    c.has("piece_retail") ? c.get("piece_retail").asLong() : PIECE);
            UUID list =
                    list("Test list " + n++, c.has("strict") && c.get("strict").asBoolean());
            for (JsonNode p : c.get("prices")) {
                price(
                        list,
                        product,
                        p.get("in").asString().equals("roll") ? roll : piece,
                        p.has("min") ? p.get("min").asString() : "0",
                        p.get("price").asLong(),
                        p.has("day") ? p.get("day").asInt() : 0);
            }
            if (c.has("resize")) {
                resize(product, c.get("resize").asString());
            }
            List<Map<String, Object>> lines = new ArrayList<>();
            for (JsonNode k : c.get("checks")) {
                lines.add(body(
                        "product_id",
                        product,
                        "qty",
                        k.get("qty").asString(),
                        "unit_id",
                        k.get("in").asString().equals("roll") ? roll : null));
            }
            JsonNode answer = resolved(list, lines);
            for (int i = 0; i < lines.size(); i++) {
                JsonNode k = c.get("checks").get(i);
                JsonNode got = answer.get(i);
                String as = name + ": " + k.get("qty").asString() + " "
                        + k.get("in").asString();
                if (k.get("source").asString().equals("refused")) {
                    assertThat(text(got, "problem")).as(as).isEqualTo("no_price_in_list");
                    continue;
                }
                assertThat(text(got, "problem")).as(as).isNull();
                assertThat(text(got, "price_source"))
                        .as(as)
                        .isEqualTo(k.get("source").asString());
                assertThat(got.get("unit_price_minor").asLong())
                        .as(as)
                        .isEqualTo(k.get("price").asLong());
                assertThat(text(got, "piece_price_minor")).as(as).isEqualTo(text(k, "each"));
                if (k.has("each") && k.get("source").asString().equals("list")) {
                    // The piece's quantity is one of pieces, so the line names none.
                    assertThat(text(got, "break_min_qty")).as(as).isEqualTo("0.000");
                }
            }
        }
    }

    // ---- sales -----------------------------------------------------------------------------

    /** The line keeps its price and what it came from; a later price or size changes neither, and a refund pays it back. */
    @Test
    void aSaleKeepsItsPriceAndARefundPaysThatPriceBack() {
        UUID product = cable("Test cable", 1_000, "100", null);
        UUID wholesale = list("Test list", false);
        price(wholesale, product, piece, 4_400);
        UUID buyer = RetailTestSupport.id(api.post("/customers", Map.of("name", "Test Buyer 01"), ADMIN));
        JsonNode cash = created(sell(wholesale, product, "2", SELLER));
        JsonNode credit = created(sell(
                wholesale,
                product,
                "2",
                ADMIN + ",retail.pricelist.use",
                "payment_method",
                "credit",
                "customer_id",
                buyer));
        price(wholesale, product, piece, 4_700);
        resize(product, "90");
        for (JsonNode sale : List.of(cash, credit)) {
            String id = sale.get("id").asString();
            JsonNode line =
                    api.get("/sales/" + id, ADMIN).getBody().get("lines").get(0);
            assertThat(line.get("sale_unit_price_minor").asLong()).isEqualTo(440_000);
            assertThat(line.get("qty").asString()).isEqualTo("200.000");
            JsonNode from = line.get("price");
            assertThat(from.get("source").asString()).isEqualTo("list");
            assertThat(from.get("price_list").asString()).isEqualTo("Test list");
            assertThat(from.get("break_min_qty").asString()).isEqualTo("0.000");
            assertThat(from.get("resolved_unit_price_minor").asLong()).isEqualTo(440_000);
            JsonNode back = created(api.postKeyed(
                    "/sales/" + id + "/returns",
                    body(
                            "lines",
                            List.of(body(
                                    "sale_line_id",
                                    line.get("id").asString(),
                                    "unit_id",
                                    roll,
                                    "qty",
                                    "1",
                                    "reason",
                                    "defective",
                                    "disposition",
                                    "restock")),
                            "refund_method",
                            sale == cash ? "cash" : "account"),
                    ADMIN + ",retail.sale.return",
                    "*",
                    UUID.randomUUID().toString()));
            assertThat(back.get("sale_return").get("total_minor").asLong()).isEqualTo(440_000);
        }
        // The next sale goes by the price and the size of today.
        assertThat(created(sell(wholesale, product, "1", SELLER))
                        .get("total_minor")
                        .asLong())
                .isEqualTo(423_000);
    }

    /** What a customer of a strict list could not buy is sold; an item with no price there at all is still refused. */
    @Test
    void aStrictListSellsThePackageOfAPricedPieceOnly() {
        UUID priced = cable("Test cable", 1_000, "100", null);
        UUID none = cable("Test cable without a price", 1_000, "100", null);
        UUID strict = list("Test list", true);
        price(strict, priced, piece, 4_400);
        assertThat(created(sell(strict, priced, "1", SELLER)).get("total_minor").asLong())
                .isEqualTo(440_000);
        ResponseEntity<JsonNode> refused = sell(strict, none, "1", SELLER);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("no_price_in_list");
    }

    /** An item nobody has priced yet (selling price 0) is never sold at 0 because its single unit has a price in the list. */
    @Test
    void aPackageNotPricedYetIsSoldAtThePriceThatFollows() {
        UUID product = cable("Test cable not priced yet", 1_000, "100", null, 0);
        for (boolean strict : new boolean[] {false, true}) {
            UUID list = list("Test list " + strict, strict);
            price(list, product, piece, 4_400);
            assertThat(created(sell(list, product, "1", SELLER))
                            .get("total_minor")
                            .asLong())
                    .isEqualTo(440_000);
            assertThat(clashes(soldOffline(list, product, 440_000, SELLER), 440_000))
                    .isEmpty();
        }
    }

    /** The list's own minimum profit judges the worked-out price; one capped at the retail price goes by the item's. */
    @Test
    void theMinimumProfitJudgesTheWorkedOutPrice() {
        UUID wholesale = list("Test list", false);
        List<Map<String, Object>> hundred = List.of(Map.of("from_cost_minor", 0, "min_profit_minor", 100));
        put(
                "/settings/profit-bands",
                ADMIN,
                Map.of(
                        "bands",
                        List.of(Map.of("from_cost_minor", 0, "min_profit_minor", 500)),
                        "sets",
                        List.of(Map.of(
                                "name",
                                "Test set",
                                "bands",
                                hundred,
                                "category_ids",
                                List.of(),
                                "price_list_ids",
                                List.of(wholesale)))));
        // Cost 435,000 a roll: 445,000 is the least on this list, 485,000 elsewhere.
        for (long each : new long[] {4_300, 4_449}) {
            UUID low = cable("Test cable low " + each, 4_350, "100", null);
            price(wholesale, low, piece, each);
            ResponseEntity<JsonNode> refused = sell(wholesale, low, "1", SELLER);
            assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
            assertThat(refused.getBody().get("code").asString()).isEqualTo("price_below_cost");
        }
        UUID enough = cable("Test cable enough", 4_350, "100", null);
        price(wholesale, enough, piece, 4_450);
        assertThat(created(sell(wholesale, enough, "1", SELLER))
                        .get("total_minor")
                        .asLong())
                .isEqualTo(445_000);
        // The price while it is typed is judged by the same set, since the line is priced from the list.
        ResponseEntity<JsonNode> live = api.post(
                "/sales/price-floor-check",
                body(
                        "branch_id",
                        t.headOffice(),
                        "product_id",
                        enough,
                        "unit_id",
                        roll,
                        "qty",
                        "1",
                        "price_minor",
                        445_000,
                        "price_list_id",
                        wholesale),
                SELLER);
        assertThat(live.getStatusCode()).as("%s", live.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(live.getBody().get("ok").asBoolean()).isTrue();
        UUID capped = cable("Test cable capped", 4_350, "100", 450_000L);
        price(wholesale, capped, piece, 4_600);
        assertThat(sell(wholesale, capped, "1", SELLER).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    // ---- sold with no network --------------------------------------------------------------

    /**
     * A sale is always taken at the price it was made at. The owner is told when that is not the price of the list: a phone from
     * before this rule charged the retail price, a phone that had an older price of the piece charged what followed from that.
     */
    @Test
    void aSaleMadeWithNoNetworkIsTakenAtThePriceCharged() {
        UUID product = cable("Test cable", 1_000, "100", null);
        UUID wholesale = list("Test list", false);
        price(wholesale, product, piece, 4_400);
        assertThat(clashes(soldOffline(wholesale, product, 440_000, SELLER), 440_000))
                .isEmpty();
        assertThat(clashes(soldOffline(wholesale, product, 600_000, SELLER), 600_000))
                .containsExactly("price_changed");
        Instant before = Instant.now();
        price(wholesale, product, piece, 4_700);
        assertThat(clashes(soldOffline(wholesale, product, 440_000, SELLER), 440_000))
                .containsExactly("price_changed");
        // Typed, and more than the list asked when the sale was made, before the rise of the same day (issue #1790).
        assertThat(clashes(soldOffline(wholesale, product, 441_234, SELLER, before), 441_234))
                .containsExactly("price_typed");
        // Below that too, which staff may not do (issue #1787).
        assertThat(clashes(soldOffline(wholesale, product, 439_999, SELLER, before), 439_999))
                .containsExactlyInAnyOrder("price_typed", "below_cost");
        // The size a package had before is kept nowhere, so its price then cannot be told from a typed one.
        resize(product, "90");
        assertThat(clashes(soldOffline(wholesale, product, 470_000, SELLER), 470_000))
                .containsExactly("price_typed");
        assertThat(clashes(soldOffline(wholesale, product, 423_000, SELLER), 423_000))
                .isEmpty();
    }

    /** A strict list refused the roll before this rule, so an older phone sold none; the price it has now is taken. */
    @Test
    void aStrictListTakesAPackageSoldWithNoNetwork() {
        UUID product = cable("Test cable", 1_000, "100", null);
        UUID strict = list("Test list", true);
        price(strict, product, piece, 4_400);
        assertThat(clashes(soldOffline(strict, product, 440_000, SELLER), 440_000))
                .isEmpty();
    }
}
