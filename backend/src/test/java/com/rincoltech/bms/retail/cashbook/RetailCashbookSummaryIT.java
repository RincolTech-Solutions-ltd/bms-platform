package com.rincoltech.bms.retail.cashbook;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.CASHIER;
import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.daysAgo;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.time.LocalDate;
import java.util.LinkedHashMap;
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
 * FR-RET-27 and FR-RET-29 (ADR-022 decision 9, ADR-166): the daily cash summary agrees with the ledger's cash
 * on hand at the end of every day, on the day a record is dated and on the later day it is voided,
 * with a cash purchase and with voids made for earlier days (reversed on the record's own day); and the expenses report totals the
 * rows. One product costs 1,000 and sells at 1,500. All names and amounts are fabricated.
 */
class RetailCashbookSummaryIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;
    UUID product;
    UUID owner;
    UUID[] rent;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("cb-sum", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        product = cb.api.product("CABLE-2MM", 1_000, 1_500);
        cb.api.stockUp(hq, product, "300");
        owner = cb.party("Test Owner 01", "owner");
        rent = cb.categoryWithItem("Premises", "Shop rent", false);
    }

    JsonNode daily(String perms, LocalDate from, LocalDate to) {
        ResponseEntity<JsonNode> r =
                cb.get("/reports/cash/daily?branch_id=" + hq + "&from=" + from + "&to=" + to, perms);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    JsonNode row(JsonNode report, LocalDate day) {
        for (JsonNode r : report.get("items")) {
            if (r.get("business_date").asString().equals(day.toString())) {
                return r;
            }
        }
        throw new AssertionError("no row for " + day + " in " + report);
    }

    UUID saving(LocalDate on) {
        JsonNode s = cb.get("/savings/suggestion?branch_id=" + hq + "&date=" + on, ALL)
                .getBody();
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", hq);
        b.put("business_date", on.toString());
        b.put("suggestion_token", s.get("suggestion_token").asString());
        return RetailTestSupport.id(cb.post("/savings", b, ALL));
    }

    UUID bank(long amount, LocalDate on) {
        return RetailTestSupport.id(cb.post(
                "/bankings", Map.of("branch_id", hq, "business_date", on.toString(), "amount_minor", amount), ALL));
    }

    /** The whole fixture: a day of every kind, then a later day of voids made for the earlier days. */
    record Ids(UUID sale, UUID savings, UUID expense, UUID banking2, UUID withdrawal, UUID repayment, UUID advance) {}

    Ids theDays(LocalDate d1, LocalDate d2) {
        cb.sale(hq, "cash", product, "10", d1);
        UUID sale = RetailTestSupport.id(cb.sale(hq, "cash", product, "2", d1));
        assertThat(cb.restock(hq, product, 1_000, 1_500, "5", "cash", d1).getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        UUID savings = saving(d1);
        UUID expense = RetailTestSupport.id(cb.expense(hq, rent[0], rent[1], 2_000, d1));
        Map<String, Object> adv = new LinkedHashMap<>();
        adv.put("branch_id", hq);
        adv.put("business_date", d1.toString());
        adv.put("party_id", owner);
        adv.put("principal_minor", 1_000);
        UUID advance = RetailTestSupport.id(cb.post("/advances", adv, ALL));
        bank(3_000, d1);
        UUID withdrawal = RetailTestSupport.id(cb.post(
                "/withdrawals", Map.of("branch_id", hq, "business_date", d1.toString(), "amount_minor", 500), ALL));
        cb.sale(hq, "cash", product, "4", d2);
        UUID repayment = RetailTestSupport.id(cb.post(
                "/advances/" + advance + "/repayments",
                Map.of("branch_id", hq, "amount_minor", 400, "method", "cash", "paid_on", d2.toString()),
                ALL));
        UUID banking2 = bank(2_000, d2);
        return new Ids(sale, savings, expense, banking2, withdrawal, repayment, advance);
    }

    @Test
    void closingEqualsTheLedgerOnTheRecordDaysAndOnTheLaterDayTheVoidsAreMade() {
        LocalDate d1 = daysAgo(6);
        LocalDate d2 = daysAgo(5);
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        Ids ids = theDays(d1, d2);
        long savedOnD1 = TestDatabase.owner()
                .sql("SELECT amount_minor FROM retail_daily_savings WHERE id = ?")
                .param(ids.savings())
                .query(Long.class)
                .single();

        // Before any void: both days agree with the ledger and nothing is unexplained.
        JsonNode before = daily(ALL, d1, d2);
        for (LocalDate d : new LocalDate[] {d1, d2}) {
            JsonNode r = row(before, d);
            assertThat(r.get("closing_minor").asLong()).as("closing %s", d).isEqualTo(cb.cashOnHand(hq, d));
            assertThat(r.get("other_movements_minor").asLong()).isZero();
            assertThat(r.get("ledger_basis").asBoolean()).isTrue();
        }
        JsonNode first = row(before, d1);
        assertThat(first.get("opening_minor").asLong()).isZero();
        assertThat(first.get("cash_takings_minor").asLong()).isEqualTo(18_000);
        assertThat(first.get("cash_purchases_minor").asLong()).isEqualTo(5_000);
        assertThat(first.get("savings_minor").asLong()).isEqualTo(savedOnD1).isEqualTo(3_000);
        assertThat(first.get("expenses_minor").asLong()).isEqualTo(2_000);
        assertThat(first.get("advances_out_minor").asLong()).isEqualTo(1_000);
        assertThat(first.get("banked_minor").asLong()).isEqualTo(3_000);
        assertThat(first.get("withdrawals_in_minor").asLong()).isEqualTo(500);
        assertThat(first.get("closing_minor").asLong()).isEqualTo(18_000 - 5_000 - 3_000 - 2_000 - 1_000 - 3_000 + 500);
        assertThat(row(before, d2).get("opening_minor").asLong())
                .isEqualTo(first.get("closing_minor").asLong());

        // The voids, all made today for records of the earlier days.
        assertThat(cb.voidIt("/sales/" + ids.sale(), "Customer returned it", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.voidIt("/savings/" + ids.savings(), "Entered for the wrong shop", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.voidIt("/expenses/" + ids.expense(), "Entered twice", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.voidIt("/bankings/" + ids.banking2(), "Wrong slip", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.voidIt("/withdrawals/" + ids.withdrawal(), "Typed twice", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.voidIt("/advances/" + ids.advance() + "/repayments/" + ids.repayment(), "Wrong advance", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.voidIt("/advances/" + ids.advance(), "Not given after all", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);

        JsonNode after = daily(ALL, d1, today);
        // Both record days were banked (closed) when their records were voided, so those voids fall back to the void
        // day (ADR-166 decision 1): a past banked day is never rewritten. The one exception is the repayment of d2:
        // d2's only banking was voided just before it, so d2 was no longer closed and the repayment reverses on d2
        // itself.
        for (LocalDate d : new LocalDate[] {d1, d2}) {
            JsonNode r = row(after, d);
            assertThat(r.get("closing_minor").asLong()).as("closing %s", d).isEqualTo(cb.cashOnHand(hq, d));
            assertThat(r.get("other_movements_minor").asLong()).isZero();
        }
        assertThat(row(after, d1).get("cash_takings_minor").asLong()).isEqualTo(18_000);
        assertThat(row(after, d1).get("expenses_minor").asLong()).isEqualTo(2_000);
        // The void day carries every reversal as its own line and also agrees with the ledger.
        JsonNode voidDay = row(after, today);
        assertThat(voidDay.get("cash_sale_voids_minor").asLong()).isEqualTo(3_000);
        assertThat(voidDay.get("savings_voids_minor").asLong()).isEqualTo(savedOnD1);
        assertThat(voidDay.get("expense_voids_minor").asLong()).isEqualTo(2_000);
        assertThat(voidDay.get("advance_voids_minor").asLong()).isEqualTo(1_000);
        assertThat(voidDay.get("repayment_voids_minor").asLong()).isZero();
        assertThat(row(after, d2).get("repayment_voids_minor").asLong()).isEqualTo(400);
        assertThat(voidDay.get("banking_voids_minor").asLong()).isEqualTo(2_000);
        assertThat(voidDay.get("withdrawal_voids_minor").asLong()).isEqualTo(500);
        assertThat(voidDay.get("closing_minor").asLong()).isEqualTo(cb.cashOnHand(hq, today));
        assertThat(voidDay.get("other_movements_minor").asLong()).isZero();
        assertThat(voidDay.get("opening_minor").asLong()).isEqualTo(cb.cashOnHand(hq, today.minusDays(1)));
    }

    /**
     * Issue #1132: an expense of an earlier day voided today corrects that day and the opening of every
     * later day, and today's expected to bank does not grow by money that never came into the till. An expense of today
     * voided today still nets out today, as before.
     */
    @Test
    void anExpenseOfAnEarlierDayVoidedTodayCorrectsThatDayAndLeavesTodaysExpectedToBankAlone() {
        LocalDate rentDay = daysAgo(4);
        LocalDate between = daysAgo(2);
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        UUID old = RetailTestSupport.id(cb.expense(hq, rent[0], rent[1], 6_000, rentDay));
        cb.sale(hq, "cash", product, "2", between);
        cb.sale(hq, "cash", product, "4", today);
        JsonNode before = daily(ALL, rentDay, today);
        long todayExpected = row(before, today).get("expected_to_bank_minor").asLong();
        long todayOpening = row(before, today).get("opening_minor").asLong();
        long betweenOpening = row(before, between).get("opening_minor").asLong();
        long rentDayExpected =
                row(before, rentDay).get("expected_to_bank_minor").asLong();

        assertThat(cb.voidIt("/expenses/" + old, "Paid from last month's savings", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);

        JsonNode after = daily(ALL, rentDay, today);
        JsonNode r = row(after, rentDay);
        assertThat(r.get("expenses_minor").asLong()).isEqualTo(6_000);
        assertThat(r.get("expense_voids_minor").asLong()).isEqualTo(6_000);
        assertThat(r.get("expected_to_bank_minor").asLong()).isEqualTo(rentDayExpected + 6_000);
        assertThat(row(after, between).get("opening_minor").asLong()).isEqualTo(betweenOpening + 6_000);
        JsonNode now = row(after, today);
        assertThat(now.get("expense_voids_minor").asLong()).isZero();
        assertThat(now.get("expected_to_bank_minor").asLong()).isEqualTo(todayExpected);
        assertThat(now.get("opening_minor").asLong()).isEqualTo(todayOpening + 6_000);
        for (LocalDate d : new LocalDate[] {rentDay, between, today}) {
            assertThat(row(after, d).get("closing_minor").asLong())
                    .as("closing %s", d)
                    .isEqualTo(cb.cashOnHand(hq, d));
            assertThat(row(after, d).get("other_movements_minor").asLong())
                    .as("other %s", d)
                    .isZero();
        }
        LocalDate reversedOn = TestDatabase.owner()
                .sql("SELECT entry_date FROM journal_entries WHERE tenant_id = ? AND idempotency_key LIKE ?")
                .params(t.tenantId(), "%retail.expense:" + old + ":void")
                .query(LocalDate.class)
                .single();
        assertThat(reversedOn).isEqualTo(rentDay);

        // Today's expense voided today nets out today, as it always did.
        UUID same = RetailTestSupport.id(cb.expense(hq, rent[0], rent[1], 1_000, today));
        assertThat(cb.voidIt("/expenses/" + same, "Entered twice", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        JsonNode sameDay = row(daily(ALL, today, today), today);
        assertThat(sameDay.get("expenses_minor").asLong()).isEqualTo(1_000);
        assertThat(sameDay.get("expense_voids_minor").asLong()).isEqualTo(1_000);
        assertThat(sameDay.get("expected_to_bank_minor").asLong()).isEqualTo(todayExpected);
    }

    JsonNode bankingDay(LocalDate day) {
        ResponseEntity<JsonNode> r =
                cb.get("/reports/cash/banking?branch_id=" + hq + "&from=" + day + "&to=" + day, ALL);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.OK);
        return row(r.getBody(), day);
    }

    LocalDate reversalDate(String kind, UUID id) {
        return TestDatabase.owner()
                .sql("SELECT entry_date FROM journal_entries WHERE tenant_id = ? AND idempotency_key LIKE ?")
                .params(t.tenantId(), "%" + kind + ":" + id + ":void")
                .query(LocalDate.class)
                .single();
    }

    /**
     * ADR-166 decision 1: an expense of a day whose till was closed (its cash banked) is reversed today, so the banked day
     * keeps its expected amount and gets no shortfall it did not have; the void is a line of today and every day agrees.
     */
    @Test
    void anExpenseOfABankedDayVoidedTodayFallsBackToTodayAndTheBankedDayKeepsItsFlag() {
        LocalDate banked = daysAgo(3);
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        cb.sale(hq, "cash", product, "4", banked);
        UUID spent = RetailTestSupport.id(cb.expense(hq, rent[0], rent[1], 1_000, banked));
        cb.sale(hq, "cash", product, "2", today);
        long expected = row(daily(ALL, banked, banked), banked)
                .get("expected_to_bank_minor")
                .asLong();
        bank(expected, banked);
        JsonNode before = bankingDay(banked);
        assertThat(before.get("flag").asString()).isEqualTo("ok");
        String listed = cb.get("/expenses?branch_id=" + hq + "&from=" + banked + "&to=" + banked, ALL)
                .getBody()
                .get("items")
                .get(0)
                .get("void_lands_on")
                .asString();
        assertThat(listed).isEqualTo(today.toString());

        assertThat(cb.voidIt("/expenses/" + spent, "Entered twice", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);

        assertThat(reversalDate("retail.expense", spent)).isEqualTo(today);
        JsonNode after = bankingDay(banked);
        assertThat(after.get("flag").asString()).isEqualTo("ok");
        assertThat(after.get("expected_minor").asLong())
                .isEqualTo(before.get("expected_minor").asLong());
        JsonNode report = daily(ALL, banked, today);
        assertThat(row(report, banked).get("expense_voids_minor").asLong()).isZero();
        assertThat(row(report, today).get("expense_voids_minor").asLong()).isEqualTo(1_000);
        for (LocalDate d : new LocalDate[] {banked, today}) {
            assertThat(row(report, d).get("closing_minor").asLong())
                    .as("closing %s", d)
                    .isEqualTo(cb.cashOnHand(hq, d));
        }
        assertThat(cb.auditPayloads("retail.expense.voided").get(0)).contains("\"reversed_on\": \"" + today + "\"");
    }

    /**
     * ADR-166 decision 3: a void made before the change has its reversal on the day the void was made, and still reads on
     * that day (the voids lines follow the reversal's own date). Here the reversal is moved to today by hand, as the old
     * rule would have posted it.
     */
    @Test
    void anOldReversalDatedOnItsVoidDayStillReadsOnItsVoidDay() {
        LocalDate dated = daysAgo(2);
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        UUID old = RetailTestSupport.id(cb.expense(hq, rent[0], rent[1], 2_500, dated));
        cb.sale(hq, "cash", product, "2", today);
        assertThat(cb.voidIt("/expenses/" + old, "Entered twice", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(reversalDate("retail.expense", old)).isEqualTo(dated);
        // The ledger refuses a change to a posted entry (insufficient_privilege) unless the table owner lets it through
        // for this statement, as BusinessClosureIT arranges its fixture.
        TestDatabase.owner()
                .sql("DO $$ BEGIN PERFORM set_config('bms.allow_mutation', 'on', true);"
                        + " UPDATE journal_entries SET entry_date = DATE '" + today + "' WHERE tenant_id = '"
                        + t.tenantId() + "' AND idempotency_key LIKE '%retail.expense:" + old + ":void'; END $$")
                .update();

        JsonNode report = daily(ALL, dated, today);
        assertThat(row(report, dated).get("expense_voids_minor").asLong()).isZero();
        assertThat(row(report, today).get("expense_voids_minor").asLong()).isEqualTo(2_500);
        for (LocalDate d : new LocalDate[] {dated, today}) {
            assertThat(row(report, d).get("closing_minor").asLong())
                    .as("closing %s", d)
                    .isEqualTo(cb.cashOnHand(hq, d));
            assertThat(row(report, d).get("other_movements_minor").asLong())
                    .as("other %s", d)
                    .isZero();
        }
    }

    /** A manual journal of {@code amount} into the head office's cash on hand, dated {@code on}, against opening equity. */
    void manualCashJournal(LocalDate on, long amount) {
        UUID period = TestDatabase.owner()
                .sql("SELECT id FROM gl_periods WHERE tenant_id = ? AND year = ? AND month = ?")
                .params(t.tenantId(), on.getYear(), on.getMonthValue())
                .query(UUID.class)
                .single();
        TestDatabase.owner()
                .sql("""
                        WITH e AS (INSERT INTO journal_entries (id, tenant_id, branch_id, entry_no, entry_date, period_id,
                                       reference, source_module, source_type)
                                   VALUES (gen_random_uuid(), ?, ?, 'JE90000001', ?, ?, 'MANUAL-TEST', 'test', 'fixture')
                                   RETURNING id)
                        INSERT INTO journal_lines (id, tenant_id, entry_id, line_no, account_id, debit, credit, currency)
                        SELECT gen_random_uuid(), ?, e.id, 1, ?, ?, 0, 'UGX' FROM e
                        UNION ALL SELECT gen_random_uuid(), ?, e.id, 2, ?, 0, ?, 'UGX' FROM e
                        """)
                .params(
                        t.tenantId(),
                        hq,
                        java.sql.Date.valueOf(on),
                        period,
                        t.tenantId(),
                        t.account("cash_on_hand"),
                        amount,
                        t.tenantId(),
                        t.account("opening_balance_equity"),
                        amount)
                .update();
    }

    @Test
    void aManualJournalToCashShowsAsOtherMovementsAndIsNeverHidden() {
        LocalDate d1 = daysAgo(4);
        cb.sale(hq, "cash", product, "2", d1);
        manualCashJournal(d1, 700);

        JsonNode r = row(daily(ALL, d1, d1), d1);

        assertThat(r.get("other_movements_minor").asLong()).isEqualTo(700);
        assertThat(r.get("closing_minor").asLong()
                        + r.get("other_movements_minor").asLong())
                .isEqualTo(cb.cashOnHand(hq, d1));
    }

    // JUSTIFICATION-A3: the review of #1165 (must-fix A) asks for a server test that a manual journal is not in
    // `closing_minor` already, so the Cash summary's closing (closing plus other changes) never counts it twice.
    @Test
    void aManualJournalIsOnlyInOtherMovementsSoClosingPlusOtherIsTheLedgerAndTheNextOpening() {
        // Issue #1164: the PWA shows closing_minor + other_movements_minor as the closing cash. That is right only if
        // closing_minor is the opening plus the listed lines and the journal sits in other_movements_minor alone.
        LocalDate d1 = daysAgo(4);
        LocalDate d2 = daysAgo(3);
        cb.sale(hq, "cash", product, "2", d1);
        manualCashJournal(d1, 3_000);
        cb.sale(hq, "cash", product, "1", d2);

        JsonNode report = daily(ALL, d1, d2);
        JsonNode first = row(report, d1);
        JsonNode next = row(report, d2);

        long opening = first.get("opening_minor").asLong();
        assertThat(first.get("closing_minor").asLong())
                .as("the listed lines only: one sale of 3,000")
                .isEqualTo(opening + 3_000);
        assertThat(first.get("other_movements_minor").asLong()).isEqualTo(3_000);
        long books = first.get("closing_minor").asLong()
                + first.get("other_movements_minor").asLong();
        assertThat(books).isEqualTo(cb.cashOnHand(hq, d1)).isEqualTo(opening + 6_000);
        assertThat(next.get("opening_minor").asLong()).isEqualTo(books);
        assertThat(next.get("closing_minor").asLong()).isEqualTo(books + 1_500);
        assertThat(next.get("other_movements_minor").asLong()).isZero();
        assertThat(next.get("closing_minor").asLong()).isEqualTo(cb.cashOnHand(hq, d2));
    }

    @Test
    void anImportedDayHasNoLedgerBasisAndNoOpeningOrClosing() {
        LocalDate old = daysAgo(20);
        TestDatabase.owner()
                .sql("""
                        INSERT INTO retail_sales (id, tenant_id, branch_id, sale_no, sale_date, payment_method, currency,
                            total_minor, cost_total_minor, paid_minor, status, historical, created_by)
                        VALUES (gen_random_uuid(), ?, ?, 'RSHIST0002', ?, 'cash', 'UGX', 9000, 6000, 9000, 'completed', true,
                            '00000000-0000-0000-0000-000000000000')
                        """)
                .params(t.tenantId(), hq, java.sql.Date.valueOf(old))
                .update();

        JsonNode r = row(daily(ALL, old, old), old);

        assertThat(r.get("ledger_basis").asBoolean()).isFalse();
        assertThat(r.get("historical").asBoolean()).isTrue();
        assertThat(r.get("cash_takings_minor").asLong()).isEqualTo(9_000);
        assertThat(r.has("opening_minor")).isFalse();
        assertThat(r.has("closing_minor")).isFalse();
        assertThat(r.has("other_movements_minor")).isFalse();
        assertThat(r.has("unbanked_running_minor")).isFalse();
    }

    @Test
    void aCashiersSummaryCarriesNoCostProfitOrSavingsFigureAndIgnoresACashRestock() {
        LocalDate d1 = daysAgo(3);
        cb.sale(hq, "cash", product, "10", d1);
        saving(d1);
        JsonNode without = row(daily(CASHIER, d1, d1), d1);
        cb.restock(hq, product, 1_000, 1_500, "5", "cash", d1);

        JsonNode withRestock = row(daily(CASHIER, d1, d1), d1);

        assertThat(withRestock.get("cash_expected_minor").asLong())
                .isEqualTo(without.get("cash_expected_minor").asLong())
                .isEqualTo(15_000);
        for (String field : new String[] {
            "cash_purchases_minor",
            "savings_minor",
            "savings_voids_minor",
            "opening_minor",
            "closing_minor",
            "other_movements_minor",
            "expected_to_bank_minor",
            "unbanked_running_minor",
            "daily_profit_minor"
        }) {
            assertThat(withRestock.has(field)).as("cashier sees %s", field).isFalse();
        }
        // The profit reader sees the components and the profit.
        JsonNode admin = row(daily(ALL, d1, d1), d1);
        assertThat(admin.get("cash_purchases_minor").asLong()).isEqualTo(5_000);
        assertThat(admin.get("savings_minor").asLong()).isEqualTo(2_500);
        assertThat(admin.get("daily_profit_minor").asLong()).isEqualTo(5_000);
        assertThat(admin.get("expected_to_bank_minor").asLong()).isEqualTo(15_000 - 5_000 - 2_500);
    }

    @Test
    void theExpensesReportTotalsTheRowsByCategoryAndItemAndExcludesVoids() {
        UUID[] fuel = cb.categoryWithItem("Transport", "Fuel", false);
        UUID repairs = RetailTestSupport.id(cb.post(
                "/expense-categories/" + fuel[0] + "/items",
                Map.of("name", "Repairs"),
                CashbookTestSupport.CASHBOOK_ADMIN));
        LocalDate d = daysAgo(2);
        cb.expense(hq, rent[0], rent[1], 3_000, d);
        cb.expense(hq, rent[0], rent[1], 2_000, d);
        cb.expense(hq, fuel[0], fuel[1], 1_000, d);
        cb.expense(hq, fuel[0], repairs, 4_000, d);
        UUID wrong = RetailTestSupport.id(cb.expense(hq, fuel[0], fuel[1], 9_000, d));
        cb.voidIt("/expenses/" + wrong, "Entered twice", ALL);
        String q = "?branch_id=" + hq + "&from=" + daysAgo(5) + "&to=" + LocalDate.now(BusinessClock.DEFAULT_ZONE);

        JsonNode byCategory = cb.get("/reports/cash/expenses" + q, CASHIER).getBody();
        assertThat(byCategory.get("total_minor").asLong()).isEqualTo(10_000);
        assertThat(byCategory.get("count").asLong()).isEqualTo(4);
        assertThat(byCategory.get("items").get(0).get("label").asString()).isEqualTo("Premises");
        assertThat(byCategory.get("items").get(1).get("label").asString()).isEqualTo("Transport");
        assertThat(byCategory.get("items").get(0).get("total_minor").asLong()).isEqualTo(5_000);
        assertThat(byCategory.get("items").get(1).get("total_minor").asLong()).isEqualTo(5_000);

        JsonNode byItem =
                cb.get("/reports/cash/expenses" + q + "&group_by=item", CASHIER).getBody();
        assertThat(byItem.get("items").size()).isEqualTo(3);
        assertThat(byItem.get("items").get(0).get("label").asString()).isEqualTo("Premises / Shop rent");
        assertThat(byItem.get("items").get(0).get("total_minor").asLong()).isEqualTo(5_000);
        assertThat(byItem.get("items").get(1).get("label").asString()).isEqualTo("Transport / Repairs");
        assertThat(byItem.get("items").get(1).get("total_minor").asLong()).isEqualTo(4_000);
        assertThat(byItem.get("items").get(2).get("total_minor").asLong()).isEqualTo(1_000);

        JsonNode withVoids = cb.get("/reports/cash/expenses" + q + "&include_voided=true", CASHIER)
                .getBody();
        assertThat(withVoids.get("total_minor").asLong()).isEqualTo(19_000);
        assertThat(cb.get("/reports/cash/expenses" + q + "&group_by=month", CASHIER)
                        .getBody()
                        .get("items")
                        .size())
                .isBetween(1, 2);
        assertThat(cb.get("/reports/cash/expenses" + q + "&group_by=branch", CASHIER)
                        .getBody()
                        .get("items")
                        .get(0)
                        .get("label")
                        .asString())
                .isEqualTo("Head Office");
        assertThat(cb.get("/reports/cash/expenses?group_by=nonsense", CASHIER).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    @Test
    void aRangeOverAYearIsRefused() {
        assertThat(cb.get(
                                "/reports/cash/daily?from=" + daysAgo(500) + "&to="
                                        + LocalDate.now(BusinessClock.DEFAULT_ZONE),
                                ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    @Test
    void savingsRecordedTodayShowInTodaysSummaryNextToTheDaysSales() {
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        cb.sale(hq, "cash", product, "10", today);
        cb.sale(hq, "mobile_money", product, "2", today);
        UUID id = saving(today);
        assertThat(id).isNotNull();

        JsonNode r = row(daily(ALL, today, today), today);

        // Ten cash units at 1,500 and a profit of 500 each over the day's 12 units: half of 6,000.
        assertThat(r.get("cash_takings_minor").asLong()).isEqualTo(15_000);
        assertThat(r.get("savings_minor").asLong()).isEqualTo(3_000);
        assertThat(r.get("savings_voids_minor").asLong()).isZero();
    }
}
