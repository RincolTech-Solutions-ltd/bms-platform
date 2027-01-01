package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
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
 * The last slice of issue #1055 (ADR-154, FR-RET-114, NFR-OFF-16): the whole stock count kept on the phone and committed once
 * online, dated the day it was made and refused plainly when someone else moved a counted item since; New item here on Count
 * stock, Move stock and usage naming an item added offline by its temporary id; and a repayment of an advance that is itself
 * still kept on the phone, naming it by its temporary id. Each is sent in order under its own key, recorded once however
 * often it is sent, and records nothing when what it names was refused. Fabricated names and amounts.
 */
class RetailOfflineCountsAndAdvancesIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;
    UUID category;
    UUID unit;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("offline-counts", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        category = cb.api.category("Test Count Category");
        unit = cb.api.unit("u-count-1055");
    }

    static Map<String, Object> body(Object... pairs) {
        Map<String, Object> b = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) {
            b.put((String) pairs[i], pairs[i + 1]);
        }
        return b;
    }

    /** The offline block of an entry made {@code ago} before now, the phone last online an hour before that. */
    static Map<String, Object> offline(Duration ago) {
        Instant at = Instant.now().minus(ago);
        return Map.of(
                "occurred_at",
                at.toString(),
                "online_as_of",
                at.minus(Duration.ofHours(1)).toString());
    }

    /** The day the entry in {@code sent} was made, from the time it carries: a second look at the clock may be a day on (#1627). */
    static LocalDate dayOf(Map<String, Object> sent) {
        String at = ((Map<?, ?>) sent.get("offline")).get("occurred_at").toString();
        return LocalDate.ofInstant(Instant.parse(at), BusinessClock.DEFAULT_ZONE);
    }

    /** The counts recorded so far (stocking up in a test records one too). */
    long counts() {
        return count("SELECT count(*) FROM retail_stocktakes WHERE tenant_id = ?", t.tenantId());
    }

    long count(String sql, Object... params) {
        return TestDatabase.owner().sql(sql).params(params).query(Long.class).single();
    }

    BigDecimal balance(UUID productId) {
        return TestDatabase.owner()
                .sql("SELECT qty FROM retail_stock_balances WHERE tenant_id = ? AND branch_id = ? AND product_id = ?")
                .params(t.tenantId(), hq, productId)
                .query(BigDecimal.class)
                .optional()
                .orElse(BigDecimal.ZERO);
    }

    ResponseEntity<JsonNode> keyed(String path, Map<String, Object> b, String key) {
        return cb.api.postKeyed(path, b, ALL, "*", key);
    }

    /** The whole count as the phone keeps it: every line, the big drops ticked, committed at once, made {@code ago}. */
    Map<String, Object> keptCount(Duration ago, List<UUID> acknowledged, Object... productAndQty) {
        List<Map<String, Object>> lines = new java.util.ArrayList<>();
        for (int i = 0; i < productAndQty.length; i += 2) {
            lines.add(Map.of("product_id", productAndQty[i], "counted_qty", productAndQty[i + 1]));
        }
        return body(
                "branch_id", hq, "lines", lines, "commit", true, "acknowledged", acknowledged, "offline", offline(ago));
    }

    Map<String, Object> newItem(UUID clientRef, String name) {
        return body(
                "description", name,
                "category_id", category,
                "unit_id", unit,
                "cost_minor", 1_000,
                "sell_minor", 1_500,
                "client_ref", clientRef);
    }

    @Test
    void FR_RET_114_aCountKeptOfflineIsCommittedOnceOnTheDayItWasMade() {
        UUID soap = cb.api.product("CNT-SOAP", 1_000, 1_500);
        cb.api.stockUp(hq, soap, "10");
        String key = UUID.randomUUID().toString();
        Map<String, Object> count = keptCount(Duration.ofHours(26), List.of(), soap, "8");
        long before = counts();

        ResponseEntity<JsonNode> first = keyed("/stocktakes", count, key);
        assertThat(first.getStatusCode()).as("%s", first.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(first.getBody().get("status").asString()).isEqualTo("committed");
        assertThat(balance(soap)).isEqualByComparingTo("8");
        // Never re-dated: the adjustment is of the day the count was made, yesterday or before.
        LocalDate made = dayOf(count);
        assertThat(TestDatabase.owner()
                        .sql("SELECT business_date FROM retail_stock_movements WHERE tenant_id = ? AND source_id = ?")
                        .params(t.tenantId(), RetailTestSupport.id(first))
                        .query(LocalDate.class)
                        .single())
                .isEqualTo(made);
        assertThat(cb.auditPayloads("retail.entry.recorded_offline")).anyMatch(p -> p.contains("retail.stocktake"));

        // Sent again (a lost answer, a second tap): the same count, answered again, nothing moved twice.
        ResponseEntity<JsonNode> again = keyed("/stocktakes", count, key);
        assertThat(again.getStatusCode()).as("%s", again.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(RetailTestSupport.id(again)).isEqualTo(RetailTestSupport.id(first));
        assertThat(balance(soap)).isEqualByComparingTo("8");
        assertThat(counts()).isEqualTo(before + 1);
    }

    @Test
    void NFR_OFF_16_aCountNeverUndoesASaleSomeoneElseMadeSinceItIsRefusedPlainly() {
        UUID rice = cb.api.product("CNT-RICE", 1_000, 1_500);
        cb.api.stockUp(hq, rice, "10");
        Map<String, Object> count = keptCount(Duration.ofHours(1), List.of(), rice, "10");
        // While the phone was offline after counting, someone else sold 2 at the till.
        RetailTestSupport colleague = new RetailTestSupport(http, t);
        ResponseEntity<JsonNode> sold = colleague.sell(hq, "cash", rice, "2");
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);

        String key = UUID.randomUUID().toString();
        long before = counts();
        ResponseEntity<JsonNode> refused = keyed("/stocktakes", count, key);
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("stock_changed_since_count");
        assertThat(refused.getBody().get("detail").asString())
                .contains("(2 out)")
                .contains("nothing recorded is undone");
        // The sale stays: nothing was counted, and nothing is kept under the key, so it is refused the same way again.
        assertThat(balance(rice)).isEqualByComparingTo("8");
        assertThat(counts()).isEqualTo(before);
        assertThat(keyed("/stocktakes", count, key).getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
    }

    /** A cash sale kept offline of {@code qty} of {@code product}, made {@code ago} before now. */
    Map<String, Object> offlineSale(UUID product, String qty, Duration ago) {
        Instant at = Instant.now().minus(ago);
        return body(
                "branch_id", hq,
                "payment_method", "cash",
                "lines", List.of(Map.of("product_id", product, "qty", qty, "unit_price_minor", 1_500)),
                "client_sale_id", UUID.randomUUID(),
                "occurred_at", at.toString(),
                "recorded_offline", true,
                "prices_as_of", at.minus(Duration.ofHours(1)).toString());
    }

    @Test
    void NFR_OFF_16_theCountersOwnSaleMadeBeforeTheCountAndSentFirstIsNoClash() {
        UUID beans = cb.api.product("CNT-BEANS", 1_000, 1_500);
        cb.api.stockUp(hq, beans, "10");
        Map<String, Object> count = keptCount(Duration.ofHours(1), List.of(), beans, "7");
        // The counter's own sale kept on the phone before the count reaches the server first (the outbox's order).
        ResponseEntity<JsonNode> own = cb.api.postKeyed(
                "/sales",
                offlineSale(beans, "3", Duration.ofMinutes(90)),
                ALL,
                "*",
                UUID.randomUUID().toString());
        assertThat(own.getStatusCode()).as("%s", own.getBody()).isEqualTo(HttpStatus.CREATED);

        ResponseEntity<JsonNode> counted =
                keyed("/stocktakes", count, UUID.randomUUID().toString());
        assertThat(counted.getStatusCode()).as("%s", counted.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(balance(beans)).isEqualByComparingTo("7");
    }

    /**
     * Review of #1059, must-fix 1: the counter's own sale made after the count that reaches the server first (the count waited
     * on a refused new item) is a clash too, so the count never undoes it.
     */
    @Test
    void NFR_OFF_16_theCountersOwnSaleMadeAfterTheCountButSentFirstIsAClash() {
        UUID oil = cb.api.product("CNT-OIL", 1_000, 1_500);
        cb.api.stockUp(hq, oil, "10");
        Map<String, Object> count = keptCount(Duration.ofHours(1), List.of(), oil, "10");
        ResponseEntity<JsonNode> later = cb.api.postKeyed(
                "/sales",
                offlineSale(oil, "3", Duration.ofMinutes(30)),
                ALL,
                "*",
                UUID.randomUUID().toString());
        assertThat(later.getStatusCode()).as("%s", later.getBody()).isEqualTo(HttpStatus.CREATED);

        ResponseEntity<JsonNode> refused =
                keyed("/stocktakes", count, UUID.randomUUID().toString());
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("stock_changed_since_count");
        // Said as it happened, so the counter knows to count again (review of #1059).
        assertThat(refused.getBody().get("detail").asString())
                .contains("your own sale of")
                .contains("(3 out)");
        assertThat(balance(oil)).isEqualByComparingTo("7");
    }

    /**
     * Review of #1059, round 2: the counter's own sale made online after reconnecting, before the outbox sent the count, is a
     * clash judged on the server's clock alone (when the phone was last online), whatever the phone's clock says.
     */
    @Test
    void NFR_OFF_16_theCountersOwnOnlineSaleAfterReconnectingIsAClashWhateverThePhoneClock() {
        UUID salt = cb.api.product("CNT-SALT2", 1_000, 1_500);
        cb.api.stockUp(hq, salt, "10");
        Instant lastOnline = Instant.now().minus(Duration.ofHours(1));
        ResponseEntity<JsonNode> sold = cb.api.sell(hq, "cash", salt, "2");
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);
        // A phone clock running 40 minutes fast says the count was made after that sale.
        Map<String, Object> count = keptCount(Duration.ZERO, List.of(), salt, "10");
        count.put(
                "offline",
                Map.of(
                        "occurred_at",
                        Instant.now().plus(Duration.ofMinutes(40)).toString(),
                        "online_as_of",
                        lastOnline.toString()));

        ResponseEntity<JsonNode> refused =
                keyed("/stocktakes", count, UUID.randomUUID().toString());
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("detail").asString()).contains("your own sale of");
        assertThat(balance(salt)).isEqualByComparingTo("8");
    }

    /**
     * Review of #1059, must-fix 2: a phone clock running fast says the count was made after a colleague's sale; the sale is
     * judged from when the phone was last online, on the server's clock, so it is still a clash.
     */
    @Test
    void NFR_OFF_16_aFastPhoneClockNeverHidesAColleaguesSale() {
        UUID tea = cb.api.product("CNT-TEA", 1_000, 1_500);
        cb.api.stockUp(hq, tea, "10");
        Instant lastOnline = Instant.now().minus(Duration.ofHours(1));
        RetailTestSupport colleague = new RetailTestSupport(http, t);
        assertThat(colleague.sell(hq, "cash", tea, "2").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        // The phone says it counted just now, after the sale; it was last online an hour ago.
        Map<String, Object> count = keptCount(Duration.ZERO, List.of(), tea, "10");
        count.put("offline", Map.of("occurred_at", Instant.now().toString(), "online_as_of", lastOnline.toString()));

        ResponseEntity<JsonNode> refused =
                keyed("/stocktakes", count, UUID.randomUUID().toString());
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(balance(tea)).isEqualByComparingTo("8");
    }

    /** Review of #1059: a counted item someone else moved out and back in again, netting to nothing, is no clash. */
    @Test
    void NFR_OFF_16_aMovementThatNetsToNothingIsNoClash() {
        UUID jam = cb.api.product("CNT-JAM", 1_000, 1_500);
        cb.api.stockUp(hq, jam, "10");
        Map<String, Object> count = keptCount(Duration.ofMinutes(30), List.of(), jam, "9");
        RetailTestSupport colleague = new RetailTestSupport(http, t);
        assertThat(colleague.sell(hq, "cash", jam, "2").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        // Two delivered again. A colleague's count in between is another thing: see
        // aCountAmongTheMovementsIsAClashAlsoWhenTheyNetToNothing.
        ResponseEntity<JsonNode> delivered = colleague.postKeyed(
                "/purchases",
                Map.of(
                        "purchased_on",
                        LocalDate.now(BusinessClock.DEFAULT_ZONE).toString(),
                        "payment_method",
                        "cash",
                        "lines",
                        List.of(Map.of(
                                "product_id",
                                jam,
                                "cost_minor",
                                1_000,
                                "sell_minor",
                                1_500,
                                "qty_by_branch",
                                List.of(Map.of("branch_id", hq, "qty", "2"))))),
                ALL,
                "*",
                UUID.randomUUID().toString());
        assertThat(delivered.getStatusCode().is2xxSuccessful())
                .as("%s", delivered.getBody())
                .isTrue();

        ResponseEntity<JsonNode> counted =
                keyed("/stocktakes", count, UUID.randomUUID().toString());
        assertThat(counted.getStatusCode()).as("%s", counted.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(balance(jam)).isEqualByComparingTo("9");
    }

    /**
     * Issue #1828 (ADR-258): a colleague counts one more than the app has and then sells one. The two net to nothing, but a count puts the
     * app right, it moves nothing on the shelf: the phone's older count would put the sold piece back.
     */
    @Test
    void NFR_OFF_16_aCountAmongTheMovementsIsAClashAlsoWhenTheyNetToNothing() {
        UUID jam = cb.api.product("CNT-JAM2", 1_000, 1_500);
        cb.api.stockUp(hq, jam, "10");
        Map<String, Object> count = keptCount(Duration.ofMinutes(30), List.of(), jam, "11");
        RetailTestSupport colleague = new RetailTestSupport(http, t);
        colleague.stockUp(hq, jam, "11");
        assertThat(colleague.sell(hq, "cash", jam, "1").getStatusCode()).isEqualTo(HttpStatus.CREATED);

        ResponseEntity<JsonNode> refused =
                keyed("/stocktakes", count, UUID.randomUUID().toString());
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("stock_changed_since_count");
        assertThat(refused.getBody().get("detail").asString())
                .contains("CNT-JAM2")
                .contains("(in and out)");
        assertThat(balance(jam)).isEqualByComparingTo("10");
    }

    /**
     * Issue #1828 (ADR-258): a count of one more than the app has went in and its answer was lost; its maker sold one since. The same count sent
     * again carries the time it was first counted in, and is refused although the two movements net to nothing: saved, it would count the sold
     * piece back in. The same the other way round, one fewer counted and one delivered.
     */
    @Test
    void FR_RET_08_aCarriedLineIsAClashWithItsOwnFirstSaveAlsoWhenASaleCancelsIt() {
        UUID soap = cb.api.product("CNT-SOAP8", 1_000, 1_500);
        UUID salt = cb.api.product("CNT-SALT8", 1_000, 1_500);
        cb.api.stockUp(hq, soap, "10");
        cb.api.stockUp(hq, salt, "10");
        // Counted after the stock above came in, so only what moves from here on is judged.
        String counted = Instant.now().toString();
        Map<String, Object> original = Map.of("occurred_at", counted, "online_as_of", counted);
        cb.api.stockUp(hq, soap, "11");
        cb.api.stockUp(hq, salt, "9");
        assertThat(cb.api.sell(hq, "cash", soap, "1").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> delivered =
                cb.restock(hq, salt, 1_000, 1_500, "1", "cash", LocalDate.now(BusinessClock.DEFAULT_ZONE));
        assertThat(delivered.getStatusCode().is2xxSuccessful())
                .as("%s", delivered.getBody())
                .isTrue();
        long before = counts();

        ResponseEntity<JsonNode> refused = keyed(
                "/stocktakes",
                body(
                        "branch_id",
                        hq,
                        "lines",
                        List.of(
                                Map.of("product_id", soap, "counted_qty", "11", "since", original),
                                Map.of("product_id", salt, "counted_qty", "9", "since", original)),
                        "commit",
                        true,
                        "acknowledged",
                        List.of()),
                UUID.randomUUID().toString());
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("stock_changed_since_count");
        assertThat(refused.getBody().get("detail").asString())
                .contains("CNT-SOAP8")
                .contains("CNT-SALT8")
                .doesNotContain("(0")
                // Issue #1874: each of their own entries is said as what it was, with its own quantity: the first save
                // is a
                // count and no sale.
                .contains(
                        "a count you saved earlier, of Test Product CNT-SALT8 (1 out), Test Product CNT-SOAP8 (1 in), went in first")
                .contains("your own sale of Test Product CNT-SOAP8 (1 out) made after the count")
                .contains("your own entry of Test Product CNT-SALT8 (1 in) reached the server first");
        assertThat(balance(soap)).isEqualByComparingTo("10");
        assertThat(balance(salt)).isEqualByComparingTo("10");
        assertThat(counts()).isEqualTo(before);
    }

    @Test
    void NFR_OFF_16_aBigDropNotTickedOnThePhoneIsRefusedAndNothingIsKept() {
        UUID salt = cb.api.product("CNT-SALT", 1_000, 1_500);
        cb.api.stockUp(hq, salt, "10");
        String key = UUID.randomUUID().toString();
        long before = counts();
        ResponseEntity<JsonNode> refused =
                keyed("/stocktakes", keptCount(Duration.ofMinutes(30), List.of(), salt, "1"), key);
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("big_drop_not_acknowledged");
        assertThat(counts()).isEqualTo(before);
        // Fixed on the phone: the drop ticked, sent under a new key.
        ResponseEntity<JsonNode> fixed = keyed(
                "/stocktakes",
                keptCount(Duration.ofMinutes(30), List.of(salt), salt, "1"),
                UUID.randomUUID().toString());
        assertThat(fixed.getStatusCode()).as("%s", fixed.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(balance(salt)).isEqualByComparingTo("1");
    }

    @Test
    void FR_RET_114_aNewItemCountedOfflineIsCountedOnceItArrivesInOrder() {
        UUID ref = UUID.randomUUID();
        String countKey = UUID.randomUUID().toString();
        Map<String, Object> count = keptCount(Duration.ofMinutes(20), List.of(), ref, "6");

        // Sent before its item (a wrong order): refused as no such product, nothing kept under the key.
        ResponseEntity<JsonNode> early = keyed("/stocktakes", count, countKey);
        assertThat(early.getStatusCode().is4xxClientError())
                .as("%s", early.getBody())
                .isTrue();
        assertThat(count("SELECT count(*) FROM retail_stocktakes WHERE tenant_id = ?", t.tenantId()))
                .isZero();

        UUID made = RetailTestSupport.id(cb.api.post("/products", newItem(ref, "Test Count Mop"), ALL));
        ResponseEntity<JsonNode> counted = keyed("/stocktakes", count, countKey);
        assertThat(counted.getStatusCode()).as("%s", counted.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(counted.getBody().get("lines").get(0).get("product_id").asString())
                .isEqualTo(made.toString());
        assertThat(balance(made)).isEqualByComparingTo("6");
    }

    @Test
    void NFR_OFF_16_aRefusedNewItemMakesItsCountAndItsUsageRecordNothing() {
        UUID ref = UUID.randomUUID();
        Map<String, Object> bad = newItem(ref, "Test Count Bucket");
        bad.put("category_id", UUID.randomUUID());
        assertThat(cb.api.post("/products", bad, ALL).getStatusCode().is4xxClientError())
                .isTrue();
        assertThat(keyed(
                                "/stocktakes",
                                keptCount(Duration.ofMinutes(20), List.of(), ref, "2"),
                                UUID.randomUUID().toString())
                        .getStatusCode()
                        .is4xxClientError())
                .isTrue();
        Map<String, Object> usage = body(
                "branch_id",
                hq,
                "kind",
                "damaged",
                "reason",
                "Test broken",
                "lines",
                List.of(Map.of("product_id", ref, "qty", "1")),
                "offline",
                offline(Duration.ofMinutes(10)));
        assertThat(keyed("/usage", usage, UUID.randomUUID().toString())
                        .getStatusCode()
                        .is4xxClientError())
                .isTrue();
        assertThat(count("SELECT count(*) FROM retail_stocktakes WHERE tenant_id = ?", t.tenantId()))
                .isZero();
        assertThat(count("SELECT count(*) FROM retail_usage_reports WHERE tenant_id = ?", t.tenantId()))
                .isZero();
    }

    @Test
    void FR_RET_114_usageOfANewItemKeptOfflineIsRecordedOnceAgainstIt() {
        UUID ref = UUID.randomUUID();
        UUID made = RetailTestSupport.id(cb.api.post("/products", newItem(ref, "Test Count Broom"), ALL));
        cb.api.stockUp(hq, made, "5");
        Map<String, Object> usage = body(
                "branch_id",
                hq,
                "kind",
                "used",
                "reason",
                "Test used in the shop",
                "lines",
                List.of(Map.of("product_id", ref, "qty", "2")),
                "offline",
                offline(Duration.ofMinutes(10)));
        String key = UUID.randomUUID().toString();
        ResponseEntity<JsonNode> used = keyed("/usage", usage, key);
        assertThat(used.getStatusCode()).as("%s", used.getBody()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> again = keyed("/usage", usage, key);
        assertThat(again.getStatusCode().is2xxSuccessful())
                .as("%s", again.getBody())
                .isTrue();
        assertThat(balance(made)).isEqualByComparingTo("3");
    }

    @Test
    void FR_RET_114_aRepaymentOfAnAdvanceStillOnThePhoneGoesAfterItAndIsRecordedOnce() {
        UUID party = cb.party("Test Count Owner", "owner");
        UUID advanceRef = UUID.randomUUID();
        Map<String, Object> advance = body(
                "branch_id",
                hq,
                "party_id",
                party,
                "principal_minor",
                30_000,
                "client_ref",
                advanceRef,
                "offline",
                offline(Duration.ofHours(2)));
        Map<String, Object> repayment =
                body("amount_minor", 10_000, "method", "cash", "offline", offline(Duration.ofHours(1)));
        String repayKey = UUID.randomUUID().toString();

        // Sent before its advance (a wrong order): no such advance, nothing recorded or kept under the key.
        ResponseEntity<JsonNode> early = keyed("/advances/" + advanceRef + "/repayments", repayment, repayKey);
        assertThat(early.getStatusCode().is4xxClientError())
                .as("%s", early.getBody())
                .isTrue();

        String advanceKey = UUID.randomUUID().toString();
        ResponseEntity<JsonNode> made = keyed("/advances", advance, advanceKey);
        assertThat(made.getStatusCode()).as("%s", made.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID advanceId = RetailTestSupport.id(made);
        // The same advance sent again under its key, and its temporary id under another key: one advance.
        assertThat(RetailTestSupport.id(keyed("/advances", advance, advanceKey)))
                .isEqualTo(advanceId);
        assertThat(RetailTestSupport.id(
                        keyed("/advances", advance, UUID.randomUUID().toString())))
                .isEqualTo(advanceId);
        assertThat(count("SELECT count(*) FROM retail_advances WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);
        // Review of #1059, round 3: the same temporary id for another amount is refused, never answered with the first.
        Map<String, Object> other = new LinkedHashMap<>(advance);
        other.put("principal_minor", 45_000);
        ResponseEntity<JsonNode> mismatch =
                keyed("/advances", other, UUID.randomUUID().toString());
        assertThat(mismatch.getStatusCode()).as("%s", mismatch.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(mismatch.getBody().toString()).contains("client_ref_taken");
        // Review of #1059: someone who may not see that branch is refused, never shown the advance.
        ResponseEntity<JsonNode> elsewhere = new RetailTestSupport(http, t)
                .postKeyed(
                        "/advances",
                        advance,
                        ALL,
                        t.secondBranch().toString(),
                        UUID.randomUUID().toString());
        assertThat(elsewhere.getStatusCode().is4xxClientError())
                .as("%s", elsewhere.getBody())
                .isTrue();
        assertThat(String.valueOf(elsewhere.getBody())).doesNotContain(advanceId.toString());

        ResponseEntity<JsonNode> repaid = keyed("/advances/" + advanceRef + "/repayments", repayment, repayKey);
        assertThat(repaid.getStatusCode()).as("%s", repaid.getBody()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> again = keyed("/advances/" + advanceRef + "/repayments", repayment, repayKey);
        assertThat(again.getStatusCode().is2xxSuccessful())
                .as("%s", again.getBody())
                .isTrue();
        assertThat(count(
                        "SELECT count(*) FROM retail_advance_repayments WHERE tenant_id = ? AND advance_id = ?",
                        t.tenantId(),
                        advanceId))
                .isEqualTo(1);
        // Dated the day it was made, never the day it arrived.
        LocalDate made1 = dayOf(repayment);
        assertThat(TestDatabase.owner()
                        .sql("SELECT paid_on FROM retail_advance_repayments WHERE tenant_id = ?")
                        .params(t.tenantId())
                        .query(LocalDate.class)
                        .single())
                .isEqualTo(made1);
    }

    @Test
    void NFR_OFF_16_aRefusedAdvanceMakesItsKeptRepaymentRecordNothing() {
        UUID advanceRef = UUID.randomUUID();
        Map<String, Object> advance = body(
                "branch_id",
                hq,
                "party_id",
                UUID.randomUUID(),
                "principal_minor",
                30_000,
                "client_ref",
                advanceRef,
                "offline",
                offline(Duration.ofHours(2)));
        assertThat(keyed("/advances", advance, UUID.randomUUID().toString())
                        .getStatusCode()
                        .is4xxClientError())
                .isTrue();
        ResponseEntity<JsonNode> repaid = keyed(
                "/advances/" + advanceRef + "/repayments",
                body("amount_minor", 10_000, "method", "cash", "offline", offline(Duration.ofHours(1))),
                UUID.randomUUID().toString());
        assertThat(repaid.getStatusCode().is4xxClientError())
                .as("%s", repaid.getBody())
                .isTrue();
        assertThat(count("SELECT count(*) FROM retail_advance_repayments WHERE tenant_id = ?", t.tenantId()))
                .isZero();
        assertThat(count("SELECT count(*) FROM retail_new_record_refs WHERE tenant_id = ?", t.tenantId()))
                .isZero();
    }

    /**
     * Review of #1059, rounds 4 and 5: a count of Soap and Rice is refused for a colleague's Rice; the counter then sells 3 Soap
     * online (it leaves the phone at once). Fixed with Rice counted again and Soap carried over as it was, the Soap line keeps
     * the refused count's times, so the sale is a clash and nothing is undone; with Soap counted again too, it is saved.
     */
    @Test
    void NFR_OFF_16_aLineCarriedOverByFixNeverUndoesTheCountersOwnOnlineSale() {
        UUID soap = cb.api.product("CNT-SOAP4", 1_000, 1_500);
        UUID rice = cb.api.product("CNT-RICE4", 1_000, 1_500);
        cb.api.stockUp(hq, soap, "10");
        cb.api.stockUp(hq, rice, "5");
        Map<String, Object> original = offline(Duration.ofHours(2));
        Map<String, Object> first = keptCount(Duration.ofHours(2), List.of(), soap, "10", rice, "5");
        first.put("offline", original);
        RetailTestSupport colleague = new RetailTestSupport(http, t);
        assertThat(colleague.sell(hq, "cash", rice, "1").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(keyed("/stocktakes", first, UUID.randomUUID().toString()).getStatusCode())
                .isEqualTo(HttpStatus.CONFLICT);
        // Back online, the counter sells 3 Soap: the sale is recorded and leaves the phone.
        assertThat(cb.api.sell(hq, "cash", soap, "3").getStatusCode()).isEqualTo(HttpStatus.CREATED);

        Map<String, Object> now = Map.of(
                "occurred_at",
                Instant.now().toString(),
                "online_as_of",
                Instant.now().toString());
        Map<String, Object> carried = body(
                "branch_id",
                hq,
                "lines",
                List.of(
                        Map.of("product_id", soap, "counted_qty", "10", "since", original),
                        Map.of("product_id", rice, "counted_qty", "4")),
                "commit",
                true,
                "acknowledged",
                List.of(),
                "offline",
                now);
        ResponseEntity<JsonNode> refused =
                keyed("/stocktakes", carried, UUID.randomUUID().toString());
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("detail").asString())
                .contains("your own sale of Test Product CNT-SOAP4 (3 out)")
                .doesNotContain("CNT-RICE4");
        assertThat(balance(soap)).isEqualByComparingTo("7");

        // Soap counted again as the shelf now holds it: saved, the sale kept.
        Map<String, Object> recounted = body(
                "branch_id",
                hq,
                "lines",
                List.of(Map.of("product_id", soap, "counted_qty", "7"), Map.of("product_id", rice, "counted_qty", "4")),
                "commit",
                true,
                "acknowledged",
                List.of(),
                "offline",
                now);
        ResponseEntity<JsonNode> saved =
                keyed("/stocktakes", recounted, UUID.randomUUID().toString());
        assertThat(saved.getStatusCode()).as("%s", saved.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(balance(soap)).isEqualByComparingTo("7");
        assertThat(balance(rice)).isEqualByComparingTo("4");
    }

    /**
     * Review of #1059, round 6: the counter's own online delivery or usage of a carried item between the refusal and the
     * carried re-send is a clash too, whatever it is, so the count never undoes it; a line sent with `since` and no count
     * offline block is judged as well.
     */
    @Test
    void NFR_OFF_16_aLineCarriedOverByFixNeverUndoesTheCountersOwnDeliveryOrUsage() {
        UUID soap = cb.api.product("CNT-SOAP6", 1_000, 1_500);
        UUID salt = cb.api.product("CNT-SALT6", 1_000, 1_500);
        cb.api.stockUp(hq, soap, "10");
        cb.api.stockUp(hq, salt, "10");
        Map<String, Object> original = offline(Duration.ofHours(2));
        // Online, after the refused count: 5 Soap delivered, 2 Salt used, both the counter's own.
        ResponseEntity<JsonNode> delivered =
                cb.restock(hq, soap, 1_000, 1_500, "5", "cash", LocalDate.now(BusinessClock.DEFAULT_ZONE));
        assertThat(delivered.getStatusCode().is2xxSuccessful())
                .as("%s", delivered.getBody())
                .isTrue();
        ResponseEntity<JsonNode> used = keyed(
                "/usage",
                body(
                        "branch_id",
                        hq,
                        "kind",
                        "used",
                        "reason",
                        "Test used",
                        "lines",
                        List.of(Map.of("product_id", salt, "qty", "2"))),
                UUID.randomUUID().toString());
        assertThat(used.getStatusCode()).as("%s", used.getBody()).isEqualTo(HttpStatus.CREATED);

        Map<String, Object> carried = body(
                "branch_id",
                hq,
                "lines",
                List.of(
                        Map.of("product_id", soap, "counted_qty", "10", "since", original),
                        Map.of("product_id", salt, "counted_qty", "10", "since", original)),
                "commit",
                true,
                "acknowledged",
                List.of(),
                "offline",
                Map.of(
                        "occurred_at",
                        Instant.now().toString(),
                        "online_as_of",
                        Instant.now().toString()));
        ResponseEntity<JsonNode> refused =
                keyed("/stocktakes", carried, UUID.randomUUID().toString());
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("detail").asString())
                .contains("CNT-SOAP6")
                .contains("CNT-SALT6");
        assertThat(balance(soap)).isEqualByComparingTo("15");
        assertThat(balance(salt)).isEqualByComparingTo("8");

        // The same lines with no count offline block are still judged by their own times.
        carried.remove("offline");
        ResponseEntity<JsonNode> again =
                keyed("/stocktakes", carried, UUID.randomUUID().toString());
        assertThat(again.getStatusCode()).as("%s", again.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(balance(soap)).isEqualByComparingTo("15");
    }
}
