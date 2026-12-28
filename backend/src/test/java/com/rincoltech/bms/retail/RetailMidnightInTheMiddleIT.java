package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import com.rincoltech.bms.testsupport.MovableClock;
import com.rincoltech.bms.testsupport.MovableClockConfig;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.stream.Collectors;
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
 * Issue #1637, ADR-120: a save takes today once. Midnight in Kampala is put between every two readings of the clock one
 * request makes, one after the other: the app dates the entry, so it is saved every time, on the 15th or on the 16th, and
 * is never taken for an entry of yesterday, neither refused ({@code date_not_today}) nor audited as backdated.
 */
@Import(MovableClockConfig.class)
@ResourceLock(MovableClockConfig.LOCK)
class RetailMidnightInTheMiddleIT extends IntegrationTest {

    /** 23:59:59 on the 15th and 00:00:01 on the 16th in Kampala. */
    static final Instant BEFORE = Instant.parse("2026-10-15T20:59:59Z");

    static final Instant AFTER = Instant.parse("2026-10-15T21:00:01Z");
    static final String THE_15TH = LocalDate.of(2026, 10, 15).toString();
    static final String THE_16TH = LocalDate.of(2026, 10, 16).toString();

    /** Everything but the owner's right to choose an earlier day. */
    static final String NO_BACKDATE = Arrays.stream(ALL.split(","))
            .filter(p -> !p.equals("retail.entry.backdate"))
            .collect(Collectors.joining(","));

    /** More readings than any of these requests makes. */
    static final int MANY = 60;

    @Autowired
    TestRestTemplate http;

    @Autowired
    MovableClock clock;

    CashbookTestSupport cb;
    UUID hq;
    UUID product;

    @BeforeEach
    void setUp() {
        clock.set(BEFORE);
        TestDatabase.Fixture t = TestDatabase.tenant("midnight", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        product = cb.api.product("LAMP-5W", 1_000, 1_500);
        cb.api.stockUp(hq, product, "100");
    }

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
        assertThat(before).as("sends, the first and the last on one day").isGreaterThan(2);
    }

    static final List<String> EITHER = List.of(THE_15TH, THE_16TH);

    Map<String, Object> delivery() {
        Map<String, Object> line =
                Map.of("product_id", product, "cost_minor", 1_000, "qty_by_branch", List.of(branchQty()));
        return Map.of("payment_method", "cash", "lines", List.of(line));
    }

    Map<String, Object> branchQty() {
        return Map.of("branch_id", hq, "qty", "1");
    }

    @Test
    void aPurchaseAndItsEditAreDatedOnce() {
        atEveryReading("purchased_on", EITHER, () -> new Save("/purchases", delivery()));
        atEveryReading("purchased_on", EITHER, () -> {
            UUID old = RetailTestSupport.id(cb.post("/purchases", delivery(), NO_BACKDATE));
            return new Save("/purchases/" + old + "/replace", delivery());
        });
    }

    @Test
    void anExpenseAndItsEditAreDatedOnce() {
        UUID[] rent = cb.categoryWithItem("Premises", "Shop rent", false);
        Map<String, Object> expense =
                Map.of("branch_id", hq, "category_id", rent[0], "item_id", rent[1], "amount_minor", 500);
        atEveryReading("business_date", EITHER, () -> new Save("/expenses", expense));
        atEveryReading("business_date", EITHER, () -> {
            UUID old = RetailTestSupport.id(cb.post("/expenses", expense, NO_BACKDATE));
            return new Save("/expenses/" + old + "/replace", expense);
        });
    }

    @Test
    void aBankingAWithdrawalAndAnAdvanceAreDatedOnce() {
        atEveryReading(
                "business_date", EITHER, () -> new Save("/bankings", Map.of("branch_id", hq, "amount_minor", 500)));
        atEveryReading(
                "business_date", EITHER, () -> new Save("/withdrawals", Map.of("branch_id", hq, "amount_minor", 500)));
        UUID owner = cb.party("Test Owner 01", "owner");
        atEveryReading(
                "business_date",
                EITHER,
                () -> new Save("/advances", Map.of("branch_id", hq, "party_id", owner, "principal_minor", 500)));
    }

    /** Savings are for the day their form was shown (ADR-130), the 15th, on whichever side of midnight they are read. */
    @Test
    void savingsStayOnTheDayOfTheirForm() {
        atEveryReading("business_date", List.of(THE_15TH), () -> {
            // A day is saved once, so every send has a shop of its own.
            setUp();
            assertThat(cb.sale(hq, "cash", product, "10", LocalDate.parse(THE_15TH))
                            .getStatusCode())
                    .isEqualTo(HttpStatus.CREATED);
            String token = cb.get("/savings/suggestion?branch_id=" + hq, NO_BACKDATE)
                    .getBody()
                    .get("suggestion_token")
                    .asString();
            return new Save("/savings", Map.of("branch_id", hq, "suggestion_token", token));
        });
    }
}
