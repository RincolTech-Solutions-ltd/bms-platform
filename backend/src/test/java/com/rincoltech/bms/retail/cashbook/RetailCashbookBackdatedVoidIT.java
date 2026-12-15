package com.rincoltech.bms.retail.cashbook;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.ledger.LedgerPosting;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1132 (ADR-166) on a fixed clock, 15 Dec 2026 at 09:00 in Kampala: two expenses of 30 Nov, in the month before,
 * voided on 15 Dec. A caller who may back-date corrects 30 Nov and every opening after it, and 15 Dec has nothing to bank;
 * a caller who may not, or a closed November, falls back to 15 Dec. Fabricated names and amounts.
 */
@Import({RetailCashbookBackdatedVoidIT.FixedClock.class, RetailCashbookBackdatedVoidIT.StalePeriodCheck.class})
class RetailCashbookBackdatedVoidIT extends IntegrationTest {

    /** 2026-12-15 09:00 in Kampala. */
    static final Instant NOW = Instant.parse("2026-12-15T06:00:00Z");

    static final LocalDate RENT_DAY = LocalDate.of(2026, 11, 30);
    static final LocalDate YESTERDAY = LocalDate.of(2026, 12, 14);
    static final LocalDate TODAY = LocalDate.of(2026, 12, 15);

    /** Every cash book permission but the back-date one. */
    static final String NO_BACKDATE = ALL.replace(",retail.entry.backdate", "");

    @TestConfiguration
    static class FixedClock {
        @Bean
        @Primary
        Clock fixedClock() {
            return Clock.fixed(NOW, ZoneOffset.UTC);
        }
    }

    /**
     * While {@link #PRETEND_OPEN} is set, the ledger's period check answers "open" whatever the month's status: the month
     * then closes, for the void, between its check and its posting, and the posting's own {@code period_closed} has to be
     * caught (the savepoint fallback of ADR-166 decision 3). Everything else goes to the real ledger.
     */
    static volatile boolean PRETEND_OPEN = false;

    @TestConfiguration
    static class StalePeriodCheck {
        @Bean
        static BeanPostProcessor stalePeriodCheck() {
            return new BeanPostProcessor() {
                @Override
                public Object postProcessAfterInitialization(Object bean, String name) {
                    if (!(bean instanceof LedgerPosting real)) {
                        return bean;
                    }
                    return Proxy.newProxyInstance(
                            LedgerPosting.class.getClassLoader(),
                            new Class<?>[] {LedgerPosting.class},
                            (p, m, args) -> {
                                if (PRETEND_OPEN && m.getName().equals("periodOpen")) {
                                    return true;
                                }
                                try {
                                    return m.invoke(real, args);
                                } catch (InvocationTargetException e) {
                                    throw e.getCause();
                                }
                            });
                }
            };
        }
    }

    @Autowired
    TestRestTemplate http;

    @Autowired
    BusinessClock clock;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;
    UUID product;
    UUID[] rent;
    UUID[] wages;

    @BeforeEach
    void setUp() {
        assertThat(clock.today(BusinessClock.DEFAULT_ZONE)).isEqualTo(TODAY);
        assertThat(NO_BACKDATE).doesNotContain("retail.entry.backdate").contains("retail.cashbook.void");
        t = TestDatabase.tenant("cb-backvoid", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        product = cb.api.product("TORCH-7", 1_000, 1_500);
        cb.api.stockUp(hq, product, "100");
        rent = cb.categoryWithItem("Premises", "Shop rent", false);
        wages = cb.categoryWithItem("Staff", "Salary", false);
    }

    @AfterEach
    void realPeriodCheck() {
        PRETEND_OPEN = false;
    }

    JsonNode daily(LocalDate from, LocalDate to) {
        ResponseEntity<JsonNode> r = cb.get("/reports/cash/daily?branch_id=" + hq + "&from=" + from + "&to=" + to, ALL);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    static JsonNode row(JsonNode report, LocalDate day) {
        for (JsonNode r : report.get("items")) {
            if (r.get("business_date").asString().equals(day.toString())) {
                return r;
            }
        }
        return null;
    }

    UUID[] theTwoExpenses() {
        UUID first = RetailTestSupport.id(cb.expense(hq, rent[0], rent[1], 400_000, RENT_DAY));
        UUID second = RetailTestSupport.id(cb.expense(hq, wages[0], wages[1], 900_000, RENT_DAY));
        assertThat(cb.sale(hq, "cash", product, "2", YESTERDAY).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        return new UUID[] {first, second};
    }

    String landsOn(UUID expense, String perms) {
        for (JsonNode e : cb.get("/expenses?branch_id=" + hq + "&from=" + RENT_DAY + "&to=" + RENT_DAY, perms)
                .getBody()
                .get("items")) {
            if (e.get("id").asString().equals(expense.toString())) {
                return e.get("void_lands_on").asString();
            }
        }
        throw new AssertionError("no expense " + expense);
    }

    LocalDate reversalDate(UUID expense) {
        return TestDatabase.owner()
                .sql("SELECT entry_date FROM journal_entries WHERE tenant_id = ? AND idempotency_key LIKE ?")
                .params(t.tenantId(), "%retail.expense:" + expense + ":void")
                .query(LocalDate.class)
                .single();
    }

    void voidBoth(UUID[] ids, String perms) {
        for (UUID id : ids) {
            assertThat(cb.voidIt("/expenses/" + id, "Paid from last month's savings", perms)
                            .getStatusCode())
                    .isEqualTo(HttpStatus.OK);
        }
    }

    @Test
    void voidingLastMonthsExpensesCorrectsThatDayEveryOpeningAfterItAndLeavesTodayWithNothingToBank() {
        UUID[] ids = theTwoExpenses();
        JsonNode before = daily(RENT_DAY, TODAY);
        long openingBefore = row(before, YESTERDAY).get("opening_minor").asLong();
        long runningBefore =
                row(before, YESTERDAY).get("unbanked_running_minor").asLong();
        assertThat(openingBefore).isEqualTo(-1_300_000);
        assertThat(landsOn(ids[0], ALL)).isEqualTo(RENT_DAY.toString());

        voidBoth(ids, ALL);

        JsonNode after = daily(RENT_DAY, TODAY);
        JsonNode rentDay = row(after, RENT_DAY);
        assertThat(rentDay.get("expenses_minor").asLong()).isEqualTo(1_300_000);
        assertThat(rentDay.get("expense_voids_minor").asLong()).isEqualTo(1_300_000);
        assertThat(rentDay.get("expected_to_bank_minor").asLong()).isZero();
        assertThat(rentDay.get("unbanked_running_minor").asLong()).isZero();
        JsonNode yesterday = row(after, YESTERDAY);
        assertThat(yesterday.get("opening_minor").asLong()).isEqualTo(openingBefore + 1_300_000);
        assertThat(yesterday.get("unbanked_running_minor").asLong())
                .isEqualTo(runningBefore + 1_300_000)
                .isEqualTo(3_000);
        // Nothing moved today: no row, and the expected amount the banking form shows for today is 0.
        assertThat(row(after, TODAY)).isNull();
        JsonNode expectedToday = cb.get("/bankings/expected?branch_id=" + hq + "&date=" + TODAY, ALL)
                .getBody();
        assertThat(expectedToday.get("expected_minor").asLong()).isZero();
        for (UUID id : ids) {
            assertThat(reversalDate(id)).isEqualTo(RENT_DAY);
        }
        for (LocalDate d : new LocalDate[] {RENT_DAY, YESTERDAY}) {
            assertThat(row(after, d).get("closing_minor").asLong())
                    .as("closing %s", d)
                    .isEqualTo(cb.cashOnHand(hq, d));
            assertThat(row(after, d).get("other_movements_minor").asLong())
                    .as("other %s", d)
                    .isZero();
        }
        assertThat(cb.auditPayloads("retail.expense.voided"))
                .hasSize(2)
                .allMatch(p -> p.contains("\"reversed_on\": \"" + RENT_DAY + "\""));
    }

    @Test
    void aCallerWhoMayNotBackdateVoidsADayOlderThanSevenDaysOnToday() {
        UUID[] ids = theTwoExpenses();
        assertThat(landsOn(ids[0], NO_BACKDATE)).isEqualTo(TODAY.toString());

        voidBoth(ids, NO_BACKDATE);

        for (UUID id : ids) {
            assertThat(reversalDate(id)).isEqualTo(TODAY);
        }
        JsonNode after = daily(RENT_DAY, TODAY);
        assertThat(row(after, RENT_DAY).get("expense_voids_minor").asLong()).isZero();
        assertThat(row(after, TODAY).get("expense_voids_minor").asLong()).isEqualTo(1_300_000);
        assertThat(row(after, TODAY).get("closing_minor").asLong()).isEqualTo(cb.cashOnHand(hq, TODAY));
    }

    @Test
    void anExpenseOfAClosedMonthIsVoidedOnToday() {
        UUID[] ids = theTwoExpenses();
        TestDatabase.owner()
                .sql("UPDATE gl_periods SET status = 'closed' WHERE tenant_id = ? AND year = 2026 AND month = 11")
                .param(t.tenantId())
                .update();
        assertThat(landsOn(ids[0], ALL)).isEqualTo(TODAY.toString());

        voidBoth(ids, ALL);

        for (UUID id : ids) {
            assertThat(reversalDate(id)).isEqualTo(TODAY);
        }
        JsonNode today = row(daily(TODAY, TODAY), TODAY);
        assertThat(today.get("expense_voids_minor").asLong()).isEqualTo(1_300_000);
        assertThat(today.get("closing_minor").asLong()).isEqualTo(cb.cashOnHand(hq, TODAY));
        assertThat(cb.auditPayloads("retail.expense.voided"))
                .allMatch(p -> p.contains("\"reversed_on\": \"" + TODAY + "\""));
    }

    /** ADR-166 decision 3: a month that closes after the check but before the posting is caught, and the void lands today. */
    @Test
    void aMonthClosedBetweenTheCheckAndThePostingFallsBackToTodayAndTheVoidStillSucceeds() {
        UUID[] ids = theTwoExpenses();
        TestDatabase.owner()
                .sql("UPDATE gl_periods SET status = 'closed' WHERE tenant_id = ? AND year = 2026 AND month = 11")
                .param(t.tenantId())
                .update();
        PRETEND_OPEN = true;
        assertThat(landsOn(ids[0], ALL))
                .as("the stale check still says the record's day")
                .isEqualTo(RENT_DAY.toString());

        voidBoth(ids, ALL);

        for (UUID id : ids) {
            assertThat(reversalDate(id)).isEqualTo(TODAY);
        }
        PRETEND_OPEN = false;
        JsonNode today = row(daily(TODAY, TODAY), TODAY);
        assertThat(today.get("expense_voids_minor").asLong()).isEqualTo(1_300_000);
        assertThat(today.get("closing_minor").asLong()).isEqualTo(cb.cashOnHand(hq, TODAY));
        assertThat(cb.auditPayloads("retail.expense.voided"))
                .hasSize(2)
                .allMatch(p -> p.contains("\"reversed_on\": \"" + TODAY + "\""));
    }

    /** ADR-166 decision 1: within 7 days, a caller who may not back-date still corrects the record's own day. */
    @Test
    void aCallerWhoMayNotBackdateVoidsARecordWithinSevenDaysOnItsOwnDay() {
        LocalDate recent = TODAY.minusDays(5);
        UUID id = RetailTestSupport.id(cb.expense(hq, rent[0], rent[1], 40_000, recent));
        assertThat(cb.sale(hq, "cash", product, "2", TODAY).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        String listed = cb.get("/expenses?branch_id=" + hq + "&from=" + recent + "&to=" + recent, NO_BACKDATE)
                .getBody()
                .get("items")
                .get(0)
                .get("void_lands_on")
                .asString();
        assertThat(listed).isEqualTo(recent.toString());

        assertThat(cb.voidIt("/expenses/" + id, "Entered twice", NO_BACKDATE).getStatusCode())
                .isEqualTo(HttpStatus.OK);

        assertThat(reversalDate(id)).isEqualTo(recent);
        JsonNode report = daily(recent, TODAY);
        assertThat(row(report, recent).get("expense_voids_minor").asLong()).isEqualTo(40_000);
        assertThat(row(report, TODAY).get("expense_voids_minor").asLong()).isZero();
    }
}
