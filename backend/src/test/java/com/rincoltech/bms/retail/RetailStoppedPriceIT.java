package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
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
 * Stopping a price before it starts (issue #1624, ADR-243 decision 13, FR-RET-36): the price that ended only because of
 * it goes on with no last day, and a last day a person chose stays. The cases are shared with the phone
 * (fixtures/retail/price-list-stops-1624.json). Every name and amount is invented.
 */
class RetailStoppedPriceIT extends IntegrationTest {

    static final String MANAGER = ADMIN + ",retail.pricelist.manage,retail.pricelist.use";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID pen;
    UUID piece;
    LocalDate today;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-stop", false, true);
        api = new RetailTestSupport(http, t);
        priceListsOn(api);
        pen = api.product("ST-PEN", 300, 1_000);
        piece = unitOf(pen);
        today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
    }

    static void priceListsOn(RetailTestSupport shop) {
        String settings = "core.settings.manage";
        String etag = shop.get("/settings/capabilities", settings).getHeaders().getETag();
        ResponseEntity<JsonNode> on = shop.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("price_lists", true),
                settings,
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag));
        assertThat(on.getStatusCode()).as("%s", on.getBody()).isEqualTo(HttpStatus.OK);
    }

    UUID unitOf(UUID product) {
        return UUID.fromString(
                api.get("/products/" + product, ADMIN).getBody().get("unit_id").asString());
    }

    UUID list(String name) {
        return RetailTestSupport.id(api.post("/price-lists", Map.of("name", name), MANAGER));
    }

    ResponseEntity<JsonNode> add(UUID list, String min, long price, LocalDate from, LocalDate to) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("product_id", pen);
        body.put("unit_id", piece);
        body.put("min_qty", min);
        body.put("price_minor", price);
        body.put("valid_from", from.toString());
        if (to != null) {
            body.put("valid_to", to.toString());
        }
        return api.post("/price-lists/" + list + "/items", body, MANAGER);
    }

    /** A price added from a day, that must be there. */
    UUID added(UUID list, long price, int from) {
        ResponseEntity<JsonNode> r = add(list, "0", price, today.plusDays(from), null);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    ResponseEntity<JsonNode> end(RetailTestSupport shop, UUID list, UUID item, LocalDate lastDay) {
        return shop.call(
                HttpMethod.PATCH,
                "/price-lists/" + list + "/items/" + item,
                Map.of("valid_to", lastDay.toString()),
                MANAGER,
                "*",
                Map.of());
    }

    /** What the End button sends for a price that starts today or later. */
    ResponseEntity<JsonNode> stop(UUID list, UUID item, int from) {
        return end(api, list, item, today.plusDays(from - 1));
    }

    /** The price a sale takes on a day, by the rule of PriceListRepository.price; null for the retail price. */
    Long priceOn(UUID list, int day, String qty) {
        return TestDatabase.owner()
                .sql("""
                        SELECT price_minor FROM retail_price_list_items
                         WHERE price_list_id = ? AND product_id = ? AND unit_id = ? AND min_qty <= CAST(? AS numeric)
                           AND valid_from <= CAST(? AS date) AND (valid_to IS NULL OR valid_to >= CAST(? AS date))
                         ORDER BY min_qty DESC, valid_from DESC LIMIT 1
                        """)
                .params(
                        list,
                        pen,
                        piece,
                        qty,
                        today.plusDays(day).toString(),
                        today.plusDays(day).toString())
                .query(Long.class)
                .optional()
                .orElse(null);
    }

    /** An item's last day and the price that set it, as they stand in the table: "date|id", each empty when null. */
    static String lastDay(UUID item) {
        return TestDatabase.owner().sql("""
                        SELECT coalesce(valid_to::text, '') || '|' || coalesce(ended_by_item_id::text, '')
                          FROM retail_price_list_items WHERE id = ?
                        """).param(item).query(String.class).single();
    }

    @Test
    void whatStoppingAPriceLeavesOfTheOthersIsTheSameHereAndOnThePhone() {
        JsonNode cases = JsonMapper.builder()
                .build()
                .readTree(
                        Path.of("../fixtures/retail/price-list-stops-1624.json").toFile())
                .get("cases");
        assertThat(cases.size()).isGreaterThan(8);
        int n = 0;
        for (JsonNode c : cases) {
            String name = c.get("name").asString();
            UUID list = list("Test list " + n++);
            Map<String, UUID> ids = new LinkedHashMap<>();
            Map<String, Integer> starts = new LinkedHashMap<>();
            for (JsonNode step : c.get("steps")) {
                ResponseEntity<JsonNode> r;
                if (step.has("add")) {
                    int from = step.get("from").asInt();
                    r = add(
                            list,
                            step.has("min") ? step.get("min").asString() : "0",
                            step.get("price").asLong(),
                            today.plusDays(from),
                            step.has("to") ? today.plusDays(step.get("to").asInt()) : null);
                    assertThat(r.getStatusCode())
                            .as("%s: %s", name, r.getBody())
                            .isEqualTo(HttpStatus.CREATED);
                    ids.put(step.get("add").asString(), RetailTestSupport.id(r));
                    starts.put(step.get("add").asString(), from);
                } else if (step.has("end")) {
                    r = end(api, list, ids.get(step.get("end").asString()), today);
                    assertThat(r.getStatusCode())
                            .as("%s: %s", name, r.getBody())
                            .isEqualTo(HttpStatus.OK);
                } else {
                    String which = step.get("stop").asString();
                    r = stop(list, ids.get(which), starts.get(which));
                    if (step.has("refused")) {
                        assertThat(r.getBody().get("code").asString())
                                .as(name)
                                .isEqualTo(step.get("refused").asString());
                    } else {
                        assertThat(r.getStatusCode())
                                .as("%s: %s", name, r.getBody())
                                .isEqualTo(HttpStatus.OK);
                    }
                }
            }
            for (JsonNode check : c.get("checks")) {
                int day = check.get(0).asInt();
                String qty = check.get(1).asString();
                Long price = check.get(2).isNull() ? null : check.get(2).asLong();
                assertThat(priceOn(list, day, qty))
                        .as("%s: %s on day %s", name, qty, day)
                        .isEqualTo(price);
            }
            List<String> open = new ArrayList<>();
            ids.forEach((which, id) -> {
                if (lastDay(id).equals("|")) {
                    open.add(which);
                }
            });
            assertThat(open)
                    .as("%s: with no last day", name)
                    .containsExactlyElementsOf(
                            c.get("open").valueStream().map(JsonNode::asString).toList());
        }
    }

    @Test
    void theAnswerNamesTheLaterPriceAndTheHistorySaysWhatWasOpenedAgain() {
        UUID list = list("Test list");
        UUID now = added(list, 900, 0);
        UUID later = added(list, 800, 10);
        JsonNode items =
                api.get("/price-lists/" + list + "/items", MANAGER).getBody().get("items");
        for (JsonNode i : items) {
            boolean first = i.get("id").asString().equals(now.toString());
            assertThat(i.has("ended_by_item_id")
                            && !i.get("ended_by_item_id").isNull()
                            && i.get("ended_by_item_id").asString().equals(later.toString()))
                    .isEqualTo(first);
        }
        assertThat(stop(list, later, 10).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(TestDatabase.owner()
                        .sql("SELECT data::text FROM audit_log WHERE tenant_id = ? AND entity_id = ?"
                                + " AND action = 'retail.price_list_item.opened_again'")
                        .params(t.tenantId(), now)
                        .query(String.class)
                        .single())
                .contains(later.toString())
                .contains(today.plusDays(9).toString());
        // The price stopped stays in the history as one that counted on no day.
        assertThat(lastDay(later)).isEqualTo(today.plusDays(9) + "|");
    }

    /** Issue #1646: a planned price put right on its own first day passes its name on, and the earlier price's history says so. */
    @Test
    void theHistorySaysWhenAnotherPriceBecomesTheCauseOfTheLastDay() {
        UUID list = list("Test list");
        UUID now = added(list, 900, 0);
        UUID later = added(list, 800, 10);
        UUID right = added(list, 850, 10);
        assertThat(lastDay(now)).isEqualTo(today.plusDays(9) + "|" + right);
        assertThat(TestDatabase.owner()
                        .sql("SELECT data::text FROM audit_log WHERE tenant_id = ? AND entity_id = ?"
                                + " AND action = 'retail.price_list_item.ended_by_changed'")
                        .params(t.tenantId(), now)
                        .query(String.class)
                        .single())
                .contains(later.toString())
                .contains(right.toString());
    }

    /** A last day set before this release has no name: it reads as chosen, and stays. */
    @Test
    void aLastDayOfBeforeThisReleaseStays() {
        UUID list = list("Test list");
        UUID now = added(list, 900, 0);
        UUID later = added(list, 800, 10);
        TestDatabase.owner()
                .sql("DO $$ BEGIN PERFORM set_config('bms.allow_mutation', 'on', true);"
                        + " UPDATE retail_price_list_items SET ended_by_item_id = NULL WHERE id = '" + now
                        + "'; END $$")
                .update();
        assertThat(stop(list, later, 10).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(lastDay(now)).isEqualTo(today.plusDays(9) + "|");
        assertThat(priceOn(list, 10, "1")).isNull();
    }

    /** The owner cannot move the last day the later price set, and one brought forward otherwise is a person's. */
    @Test
    void aLastDayChangedAfterwardsIsAPersons() {
        UUID list = list("Test list");
        UUID now = added(list, 900, 0);
        UUID later = added(list, 800, 10);
        assertThat(end(api, list, now, today.plusDays(4)).getBody().get("code").asString())
                .isEqualTo("price_item_closed");
        assertThat(lastDay(now)).isEqualTo(today.plusDays(9) + "|" + later);
        // As the release before this one would write it: the day alone, with no word of the column.
        TestDatabase.owner()
                .sql("UPDATE retail_price_list_items SET valid_to = valid_from + 4 WHERE id = ?")
                .param(now)
                .update();
        assertThat(lastDay(now)).isEqualTo(today.plusDays(4) + "|");
        assertThat(stop(list, later, 10).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(lastDay(now)).isEqualTo(today.plusDays(4) + "|");
    }

    /** The guard trigger opens a price again only when the one that ended it was stopped before it ran. */
    @Test
    void theDatabaseOpensAPriceAgainOnlyAfterTheLaterOneWasStopped() {
        UUID list = list("Test list");
        UUID now = added(list, 900, 0);
        UUID later = added(list, 800, 10);
        var owner = TestDatabase.owner();
        String again = "UPDATE retail_price_list_items SET valid_to = NULL, ended_by_item_id = NULL WHERE id = ?";
        assertThatThrownBy(() -> owner.sql(again).param(now).update())
                .hasStackTraceContaining("only valid_to may be set");
        UUID chosen = RetailTestSupport.id(add(list, "5", 700, today, today.plusDays(9)));
        assertThatThrownBy(() -> owner.sql(again).param(chosen).update())
                .hasStackTraceContaining("only valid_to may be set");
        // A last day a person chose is never given a name afterwards.
        assertThatThrownBy(() -> owner.sql("UPDATE retail_price_list_items SET ended_by_item_id = ? WHERE id = ?")
                        .params(later, chosen)
                        .update())
                .hasStackTraceContaining("only valid_to may be set");
    }

    /** Six people at once: the price is stopped once, and what was before it goes on, whoever comes second. */
    @Test
    void stoppedByTwoAtOnceOrWhileAnotherIsAddedOnePriceIsLeftOpen() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(6);
        try {
            for (int round = 0; round < 3; round++) {
                UUID list = list("Test list " + round);
                UUID now = added(list, 900, 0);
                UUID later = added(list, 800, 10);
                List<Future<ResponseEntity<JsonNode>>> stops = new ArrayList<>();
                for (int i = 0; i < 5; i++) {
                    stops.add(pool.submit(() -> stop(list, later, 10)));
                }
                Future<ResponseEntity<JsonNode>> other =
                        pool.submit(() -> add(list, "0", 700, today.plusDays(10), null));
                int stopped = 0;
                for (Future<ResponseEntity<JsonNode>> f : stops) {
                    ResponseEntity<JsonNode> r = f.get();
                    if (r.getStatusCode() == HttpStatus.OK) {
                        stopped++;
                    } else {
                        assertThat(r.getBody().get("code").asString()).isEqualTo("price_item_closed");
                    }
                }
                assertThat(stopped).isLessThanOrEqualTo(1);
                // The new price took the place of the stopped one or of the one before it: either way it is the next.
                assertThat(other.get().getStatusCode()).isEqualTo(HttpStatus.CREATED);
                UUID next = RetailTestSupport.id(other.get());
                assertThat(lastDay(now)).isEqualTo(today.plusDays(9) + "|" + next);
                assertThat(stop(list, next, 10).getStatusCode()).isEqualTo(HttpStatus.OK);
                assertThat(lastDay(now)).isEqualTo("|");
            }
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void anotherBusinessAndWhoMayNotSetPricesStopNothing() {
        UUID list = list("Test list");
        UUID now = added(list, 900, 0);
        UUID later = added(list, 800, 10);
        String before = lastDay(now);
        RetailTestSupport theirs = new RetailTestSupport(http, TestDatabase.tenant("retail-stop-other", false, true));
        priceListsOn(theirs);
        assertThat(end(theirs, list, later, today.plusDays(9)).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(api.call(
                                HttpMethod.PATCH,
                                "/price-lists/" + list + "/items/" + later,
                                Map.of("valid_to", today.plusDays(9).toString()),
                                RetailTestSupport.SALES,
                                "*",
                                Map.of())
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(lastDay(now)).isEqualTo(before);
        assertThat(lastDay(later)).isEqualTo("|");
    }

    /** A size made from another takes its planned prices along, and stopping its own gives its own price back. */
    @Test
    void aNewSizeTakesTheReasonOfTheLastDayWithItsPrices() {
        ResponseEntity<JsonNode> family =
                api.post("/products/" + pen + "/family", Map.of("size", "S", "sizes", List.of("M")), ADMIN);
        assertThat(family.getStatusCode()).as("%s", family.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID list = list("Test list");
        added(list, 900, 0);
        added(list, 800, 10);
        ResponseEntity<JsonNode> more = api.post(
                "/product-families/" + family.getBody().get("id").asString() + "/variants",
                Map.of("sizes", List.of("L")),
                MANAGER);
        assertThat(more.getStatusCode()).as("%s", more.getBody()).isEqualTo(HttpStatus.CREATED);
        Map<Long, UUID> copies = new LinkedHashMap<>();
        for (JsonNode i :
                api.get("/price-lists/" + list + "/items", MANAGER).getBody().get("items")) {
            if (!i.get("product_id").asString().equals(pen.toString())) {
                copies.put(
                        i.get("price_minor").asLong(),
                        UUID.fromString(i.get("id").asString()));
            }
        }
        assertThat(copies).hasSize(2);
        assertThat(lastDay(copies.get(900L))).isEqualTo(today.plusDays(9) + "|" + copies.get(800L));
        assertThat(stop(list, copies.get(800L), 10).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(lastDay(copies.get(900L))).isEqualTo("|");
    }
}
