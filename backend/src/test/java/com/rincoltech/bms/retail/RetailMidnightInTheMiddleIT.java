package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static com.rincoltech.bms.testsupport.HeldLocks.run;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import com.rincoltech.bms.testsupport.HeldLocks;
import com.rincoltech.bms.testsupport.MovableClock;
import com.rincoltech.bms.testsupport.MovableClockConfig;
import java.sql.Connection;
import java.sql.Date;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.parallel.ResourceLock;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1637, ADR-120: a purchase, a banking, a withdrawal, savings and an expense take today once, after their locks.
 * First, midnight in Kampala is put between every two readings of the clock one request makes: the app dates the entry, so
 * it is saved every time and is never taken for an entry of yesterday. Then a save is made to wait for each lock it takes
 * while midnight passes: it is an entry of the new day, judged by what the new day holds.
 */
@Import(MovableClockConfig.class)
@ResourceLock(MovableClockConfig.LOCK)
class RetailMidnightInTheMiddleIT extends IntegrationTest {

    /** 23:59:59 on the 15th and 00:00:01 on the 16th in Kampala. */
    static final Instant BEFORE = Instant.parse("2026-10-15T20:59:59Z");

    static final Instant AFTER = Instant.parse("2026-10-15T21:00:01Z");
    static final String THE_15TH = "2026-10-15";
    static final String THE_16TH = "2026-10-16";
    static final List<String> EITHER = List.of(THE_15TH, THE_16TH);

    /** Everything but the owner's right to choose an earlier day. */
    static final String NO_BACKDATE = Arrays.stream(ALL.split(","))
            .filter(p -> !p.equals("retail.entry.backdate"))
            .collect(Collectors.joining(","));

    /** More readings than any of these requests makes. */
    static final int MANY = 60;

    /** The key as CashbookRepository.lockBranchDay makes it: the day goes in as a date, whose text the driver decides. */
    static final String DAY_LOCK = "SELECT pg_advisory_xact_lock(hashtextextended(? || ':retail.cash_day:'"
            + " || CAST(? AS text) || ':' || CAST(? AS text), 0))";

    static final String SOURCE_LOCK =
            "SELECT pg_advisory_xact_lock(hashtextextended(? || ':retail.paid_from:' || ?, 0))";

    @Autowired
    TestRestTemplate http;

    @Autowired
    MovableClock clock;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;
    UUID product;

    @BeforeEach
    void setUp() {
        clock.set(BEFORE);
        t = TestDatabase.tenant("midnight", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        product = cb.api.product("LAMP-5W", 1_000, 1_500);
        cb.api.stockUp(hq, product, "100");
    }

    // ------------------------------------------------------------------- between every two readings

    record Save(String path, Map<String, Object> body) {}

    /**
     * Sends the save with midnight before its first reading, then after one reading, after two and so on until the request
     * is over before midnight. What {@code save} arranges first is done before midnight.
     */
    void atEveryReading(String dateField, List<String> days, Supplier<Save> save) {
        int before = 0;
        do {
            assertThat(before).as("readings of the clock in one request").isLessThan(MANY);
            clock.set(BEFORE);
            Save next = save.get();
            clock.turnAfter(before, AFTER);
            ResponseEntity<JsonNode> saved = cb.post(next.path(), next.body(), NO_BACKDATE);
            assertThat(saved.getStatusCode())
                    .as("%s, midnight after %d readings: %s", next.path(), before, saved.getBody())
                    .isEqualTo(HttpStatus.CREATED);
            assertThat(saved.getBody().get(dateField).asString()).isIn(days);
            assertThat(cb.auditPayloads("retail.entry.backdated"))
                    .as("%s, midnight after %d readings", next.path(), before)
                    .isEmpty();
            before++;
        } while (clock.turned());
        assertThat(before).as("sends, the first and the last on one day").isGreaterThan(1);
    }

    Map<String, Object> delivery() {
        return deliveryOf(List.of(product));
    }

    /** One of each item, in cash, with no date. */
    Map<String, Object> deliveryOf(List<UUID> items) {
        List<Map<String, Object>> lines = items.stream()
                .map(item -> Map.<String, Object>of(
                        "product_id",
                        item,
                        "cost_minor",
                        1_000,
                        "qty_by_branch",
                        List.of(Map.of("branch_id", hq, "qty", "1"))))
                .toList();
        return Map.of("payment_method", "cash", "lines", lines);
    }

    @Test
    void aPurchaseAndItsEditTakeTheDayOnce() {
        atEveryReading("purchased_on", EITHER, () -> new Save("/purchases", delivery()));
        atEveryReading("purchased_on", EITHER, () -> {
            UUID old = RetailTestSupport.id(cb.post("/purchases", delivery(), NO_BACKDATE));
            return new Save("/purchases/" + old + "/replace", delivery());
        });
        assertThat(editsSplitOverTwoDays()).isZero();
    }

    /** Edits whose purchase was voided on another day than the one the new purchase is dated. */
    long editsSplitOverTwoDays() {
        return TestDatabase.owner()
                .sql("""
                        SELECT count(*) FROM retail_purchase_voids v JOIN retail_purchases old ON old.id = v.purchase_id
                          JOIN retail_purchases edit ON edit.tenant_id = v.tenant_id AND edit.note = 'Replaces ' || old.purchase_no || ', edited'
                         WHERE v.tenant_id = ? AND v.voided_on <> edit.purchased_on
                        """)
                .param(t.tenantId())
                .query(Long.class)
                .single();
    }

    @Test
    void aBankingAndAWithdrawalTakeTheDayOnce() {
        Map<String, Object> body = Map.of("branch_id", hq, "amount_minor", 500);
        atEveryReading("business_date", EITHER, () -> new Save("/bankings", body));
        atEveryReading("business_date", EITHER, () -> new Save("/withdrawals", body));
    }

    @Test
    void anExpenseAndItsEditTakeTheDayOnce() {
        Map<String, Object> expense = expense(500, "cash");
        atEveryReading("business_date", EITHER, () -> new Save("/expenses", expense));
        atEveryReading("business_date", EITHER, () -> {
            UUID old = RetailTestSupport.id(cb.post("/expenses", expense, NO_BACKDATE));
            return new Save("/expenses/" + old + "/replace", expense);
        });
    }

    Map<String, Object> expense(long amount, String paidFrom) {
        UUID[] rent = cb.categoryWithItem("Premises " + UUID.randomUUID(), "Shop rent", false);
        return Map.of(
                "branch_id",
                hq,
                "category_id",
                rent[0],
                "item_id",
                rent[1],
                "amount_minor",
                amount,
                "paid_from",
                paidFrom);
    }

    /** Savings are for the day their form was shown (ADR-130), the 15th, on whichever side of midnight they are read. */
    @Test
    void savingsStayOnTheDayOfTheirForm() {
        atEveryReading("business_date", List.of(THE_15TH), () -> {
            // A day is saved once, so every send has a shop of its own.
            setUp();
            return new Save("/savings", savings(shownAt(BEFORE)));
        });
    }

    /** The token of the savings form of the 15th, after a sale that day, shown at {@code at}. */
    String shownAt(Instant at) {
        assertThat(cb.sale(hq, "cash", product, "10", LocalDate.parse(THE_15TH)).getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        clock.set(at);
        String token = cb.get("/savings/suggestion?branch_id=" + hq, NO_BACKDATE)
                .getBody()
                .get("suggestion_token")
                .asString();
        clock.set(BEFORE);
        return token;
    }

    Map<String, Object> savings(String token) {
        return Map.of("branch_id", hq, "suggestion_token", token);
    }

    // ------------------------------------------------------------------- while a save waits for a lock

    /**
     * Sends the save at 23:59:59 while another transaction holds the lock {@code sql} takes, turns the clock to 00:00:01 once
     * the save waits for it, and lets go.
     */
    ResponseEntity<JsonNode> waitingOverMidnight(String path, Map<String, Object> body, String sql, Object... params) {
        clock.set(BEFORE);
        try (Connection other = TestDatabase.ownerDataSource().getConnection()) {
            other.setAutoCommit(false);
            run(other, sql, params);
            CompletableFuture<ResponseEntity<JsonNode>> sent = sentAndWaitingFor(other, path, body);
            clock.set(AFTER);
            other.rollback();
            return sent.get(20, TimeUnit.SECONDS);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /** The save, sent and waiting for a lock of {@code holder}. */
    CompletableFuture<ResponseEntity<JsonNode>> sentAndWaitingFor(
            Connection holder, String path, Map<String, Object> body) throws Exception {
        return HeldLocks.sentAndWaitingFor(holder, () -> cb.post(path, body, NO_BACKDATE));
    }

    /** As {@link #waitingOverMidnight}, while another transaction holds the 15th of the branch. */
    ResponseEntity<JsonNode> waitingForTheDay(String path, Map<String, Object> body) {
        return waitingOverMidnight(path, body, DAY_LOCK, tenant(), hq, Date.valueOf(THE_15TH));
    }

    JsonNode created(ResponseEntity<JsonNode> saved) {
        assertThat(saved.getStatusCode()).as("%s", saved.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(cb.auditPayloads("retail.entry.backdated")).isEmpty();
        return saved.getBody();
    }

    String tenant() {
        return t.tenantId().toString();
    }

    @Test
    void aPurchaseThatWaitedOverMidnightIsOneOfTheNewDay() {
        for (String held : List.of(
                "SELECT 1 FROM retail_products WHERE id = ? FOR UPDATE",
                "SELECT 1 FROM retail_stock_balances WHERE product_id = ? FOR UPDATE")) {
            JsonNode bought = created(waitingOverMidnight("/purchases", delivery(), held, product));
            assertThat(bought.get("purchased_on").asString()).as(held).isEqualTo(THE_16TH);
        }
        clock.set(BEFORE);
        UUID old = RetailTestSupport.id(cb.post("/purchases", delivery(), NO_BACKDATE));
        JsonNode edited = created(waitingOverMidnight(
                "/purchases/" + old + "/replace",
                delivery(),
                "SELECT 1 FROM retail_products WHERE id = ? FOR UPDATE",
                product));
        assertThat(edited.get("purchased_on").asString()).isEqualTo(THE_16TH);
        assertThat(editsSplitOverTwoDays()).isZero();
    }

    /** Issue #1710: an import that waited for the stock of an item is one of the new day too, on the movement and in the books. */
    @Test
    void anImportThatWaitedOverMidnightIsOneOfTheNewDay() {
        String code = TestDatabase.owner()
                .sql("SELECT code FROM retail_products WHERE id = ?")
                .param(product)
                .query(String.class)
                .single();
        Map<String, Object> list = Map.of(
                "branch_id",
                hq,
                "csv",
                "description,category,unit,qty,sell_price,stock_only\nTest Product %s,Test Category %s,u-%s,3,,yes\n"
                        .formatted(code, code, code.toLowerCase()));
        ResponseEntity<JsonNode> done = waitingOverMidnight(
                "/products/import?dry_run=false",
                list,
                "SELECT 1 FROM retail_stock_balances WHERE product_id = ? FOR UPDATE",
                product);
        assertThat(done.getStatusCode()).as("%s", done.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(TestDatabase.owner()
                        .sql("""
                                SELECT m.business_date || ' ' || e.entry_date FROM retail_stock_movements m
                                  JOIN journal_entries e ON e.tenant_id = m.tenant_id AND e.source_type = m.source_type AND e.source_id = m.source_id
                                 WHERE m.tenant_id = ? AND m.product_id = ? AND m.note = 'Import items'
                                """)
                        .params(t.tenantId(), product)
                        .query(String.class)
                        .list())
                .containsExactly(THE_16TH + " " + THE_16TH);
    }

    /**
     * Review of #1693: the first item was never held at the shop. A sale has just made its stock row and goes on to the second
     * item. The purchase waits for the first row and holds nothing the sale needs; when it passed over the missing row and
     * held the second, each waited for the other.
     */
    @Test
    void aPurchaseWaitsInTurnForTheStockOfAnItemNewToTheShop() throws Exception {
        List<UUID> two = Stream.of(cb.api.product("NEW-1", 1_000, 1_500), cb.api.product("NEW-2", 1_000, 1_500))
                .sorted()
                .toList();
        cb.api.stockUp(hq, two.getLast(), "10");
        clock.set(BEFORE);
        try (Connection sale = TestDatabase.ownerDataSource().getConnection()) {
            sale.setAutoCommit(false);
            run(
                    sale,
                    "INSERT INTO retail_stock_balances (tenant_id, branch_id, product_id, avg_cost_minor) VALUES (?, ?, ?, 1000)",
                    t.tenantId(),
                    hq,
                    two.getFirst());
            CompletableFuture<ResponseEntity<JsonNode>> sent = sentAndWaitingFor(sale, "/purchases", deliveryOf(two));
            clock.set(AFTER);
            run(sale, "SELECT 1 FROM retail_stock_balances WHERE product_id = ? FOR UPDATE", two.getLast());
            sale.commit();
            assertThat(created(sent.get(20, TimeUnit.SECONDS))
                            .get("purchased_on")
                            .asString())
                    .isEqualTo(THE_16TH);
        }
    }

    /**
     * Issue #1698: a purchase of the second item is edited to one of the first while a sale of both holds the first and goes on to
     * the second. The edit waits for the first row and holds neither; when it locked the stock of the old purchase before that of
     * the new one, each waited for the other.
     */
    @Test
    void anEditWaitsInTurnForTheStockOfBothPurchases() throws Exception {
        List<UUID> two = Stream.of(cb.api.product("BOTH-1", 1_000, 1_500), cb.api.product("BOTH-2", 1_000, 1_500))
                .sorted()
                .toList();
        two.forEach(item -> cb.api.stockUp(hq, item, "10"));
        UUID old = RetailTestSupport.id(cb.post("/purchases", deliveryOf(List.of(two.getLast())), NO_BACKDATE));
        String lock = "SELECT 1 FROM retail_stock_balances WHERE product_id = ? FOR UPDATE";
        try (Connection sale = TestDatabase.ownerDataSource().getConnection()) {
            sale.setAutoCommit(false);
            run(sale, lock, two.getFirst());
            CompletableFuture<ResponseEntity<JsonNode>> sent =
                    sentAndWaitingFor(sale, "/purchases/" + old + "/replace", deliveryOf(List.of(two.getFirst())));
            run(sale, lock, two.getLast());
            sale.commit();
            created(sent.get(20, TimeUnit.SECONDS));
        }
        assertThat(onHand(two.getFirst())).isEqualTo("11.000");
        assertThat(onHand(two.getLast())).isEqualTo("10.000");
    }

    String onHand(UUID item) {
        return TestDatabase.owner()
                .sql("SELECT qty::text FROM retail_stock_balances WHERE branch_id = ? AND product_id = ?")
                .params(hq, item)
                .query(String.class)
                .single();
    }

    @Test
    void theVoidOfAPurchaseThatWaitedOverMidnightIsOfTheNewDay() {
        UUID bought = RetailTestSupport.id(cb.post("/purchases", delivery(), NO_BACKDATE));
        ResponseEntity<JsonNode> voided = waitingOverMidnight(
                "/purchases/" + bought + "/void",
                Map.of("reason", "Entered twice"),
                "SELECT 1 FROM retail_products WHERE id = ? FOR UPDATE",
                product);
        assertThat(voided.getStatusCode()).as("%s", voided.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(TestDatabase.owner()
                        .sql("SELECT voided_on::text FROM retail_purchase_voids WHERE purchase_id = ?")
                        .param(bought)
                        .query(String.class)
                        .single())
                .isEqualTo(THE_16TH);
    }

    @Test
    void aBankingAndItsVoidThatWaitedOverMidnightAreOfTheNewDay() {
        Map<String, Object> body = Map.of("branch_id", hq, "amount_minor", 500);
        JsonNode banked = created(waitingForTheDay("/bankings", body));
        assertThat(banked.get("business_date").asString()).isEqualTo(THE_16TH);
        assertThat(banked.get("banked_at").asString()).isEqualTo(AFTER.toString());

        // Its own banking closed the 15th, so the void corrects the day it is made on (ADR-166): the 16th.
        clock.set(BEFORE);
        UUID ofThe15th = RetailTestSupport.id(cb.post("/bankings", body, NO_BACKDATE));
        ResponseEntity<JsonNode> voided =
                waitingForTheDay("/bankings/" + ofThe15th + "/void", Map.of("reason", "Entered twice"));
        assertThat(voided.getStatusCode()).as("%s", voided.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(cb.auditPayloads("retail.banking.voided"))
                .singleElement()
                .asString()
                .contains("\"reversed_on\": \"" + THE_16TH + "\"");
    }

    @Test
    void aWithdrawalThatWaitedOverMidnightIsOfTheNewDayAndWarnsOfWhatWasTakenMeanwhile() {
        bankedOnThe15thAndTakenOnThe16th();
        JsonNode taken = created(waitingOverMidnight(
                "/withdrawals", Map.of("branch_id", hq, "amount_minor", 800), SOURCE_LOCK, tenant(), "bank:"));
        assertThat(taken.get("business_date").asString()).isEqualTo(THE_16TH);
        assertThat(taken.get("warnings").toString()).contains("bank_balance_negative");
    }

    /** 1,000 in the bank on the 15th, all of it withdrawn on the 16th. */
    void bankedOnThe15thAndTakenOnThe16th() {
        Map<String, Object> thousand = Map.of("branch_id", hq, "amount_minor", 1_000);
        clock.set(BEFORE);
        created(cb.post("/bankings", thousand, NO_BACKDATE));
        clock.set(AFTER);
        created(cb.post("/withdrawals", thousand, NO_BACKDATE));
    }

    @Test
    void anExpenseThatWaitedOverMidnightIsOfTheNewDay() {
        JsonNode cash = created(waitingForTheDay("/expenses", expense(500, "cash")));
        assertThat(cash.get("business_date").asString()).isEqualTo(THE_16TH);

        clock.set(BEFORE);
        created(cb.post("/bankings", Map.of("branch_id", hq, "amount_minor", 1_000), NO_BACKDATE));
        JsonNode bank = created(waitingOverMidnight("/expenses", expense(500, "bank"), SOURCE_LOCK, tenant(), "bank:"));
        assertThat(bank.get("business_date").asString()).isEqualTo(THE_16TH);
    }

    /** A banking closed the 15th, so the void corrects the day it is made on (ADR-166): the 16th. */
    @Test
    void theVoidOfAnExpenseThatWaitedOverMidnightIsOfTheNewDay() {
        UUID spent = RetailTestSupport.id(cb.post("/expenses", expense(500, "cash"), NO_BACKDATE));
        created(cb.post("/bankings", Map.of("branch_id", hq, "amount_minor", 500), NO_BACKDATE));
        ResponseEntity<JsonNode> voided =
                waitingForTheDay("/expenses/" + spent + "/void", Map.of("reason", "Entered twice"));
        assertThat(voided.getStatusCode()).as("%s", voided.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(cb.auditPayloads("retail.expense.voided"))
                .singleElement()
                .asString()
                .contains("\"reversed_on\": \"" + THE_16TH + "\"");
    }

    /** The second fault of the first try at #1637: both could be paid from the same money. */
    @Test
    void anExpenseThatWaitedOverMidnightSeesWhatTheNewDayAlreadyTookFromTheBank() {
        bankedOnThe15thAndTakenOnThe16th();
        ResponseEntity<JsonNode> refused =
                waitingOverMidnight("/expenses", expense(800, "bank"), SOURCE_LOCK, tenant(), "bank:");
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("bank_too_small");
    }

    /**
     * Within the grace of ADR-130 savings that waited stay on the day of their form, as if sent just after midnight. A form
     * shown long before proves nothing then: the day is over, and the person is asked to look again.
     */
    @Test
    void savingsThatWaitedOverMidnightAreJudgedAsSentAfterIt() {
        JsonNode saved = created(waitingForTheDay("/savings", savings(shownAt(BEFORE))));
        assertThat(saved.get("business_date").asString()).isEqualTo(THE_15TH);

        setUp();
        ResponseEntity<JsonNode> late =
                waitingForTheDay("/savings", savings(shownAt(BEFORE.minus(Duration.ofHours(3)))));
        assertThat(late.getStatusCode()).as("%s", late.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(late.getBody().get("code").asString()).isEqualTo("suggestion_changed");
    }
}
