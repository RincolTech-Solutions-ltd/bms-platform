package com.rincoltech.bms.retail.cashbook;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.CASHBOOK_ADMIN;
import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.daysAgo;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1134 (ADR-167): an expense paid from the shop's cash, the shop's savings or the bank. Each source posts its own
 * credit, savings and bank are refused above their balance, a void puts the money back where it came from, the drawer cash
 * book counts only cash expenses, and profit and the expenses report count them all. One product costs 1,000 and sells at
 * 1,500. All names and amounts are fabricated.
 */
class RetailExpensePaidFromIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;
    UUID product;
    UUID[] rent;
    UUID[] salary;
    LocalDate d1;
    LocalDate d2;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("cb-paid-from", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        product = cb.api.product("CABLE-2MM", 1_000, 1_500);
        cb.api.stockUp(hq, product, "100");
        rent = cb.categoryWithItem("Premises", "Shop rent", false);
        salary = cb.categoryWithItem("Staff", "Salary", false);
        d1 = daysAgo(3);
        d2 = daysAgo(2);
        // 40 sold for cash on d1: 60,000 into the drawer, 20,000 profit, half of it (10,000) set aside as savings.
        assertThat(cb.sale(hq, "cash", product, "40", d1).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        JsonNode s = cb.get("/savings/suggestion?branch_id=" + hq + "&date=" + d1, ALL)
                .getBody();
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", hq);
        b.put("business_date", d1.toString());
        b.put("suggestion_token", s.get("suggestion_token").asString());
        assertThat(cb.post("/savings", b, ALL).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(10_000);
        assertThat(cb.accountMovement("cash_on_hand", hq)).isEqualTo(50_000);
    }

    ResponseEntity<JsonNode> expense(UUID[] item, long amount, LocalDate on, String paidFrom, String perms) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", hq);
        body.put("category_id", item[0]);
        body.put("item_id", item[1]);
        body.put("amount_minor", amount);
        body.put("business_date", on.toString());
        if (paidFrom != null) {
            body.put("paid_from", paidFrom);
        }
        return cb.post("/expenses", body, perms);
    }

    JsonNode dailyRow(LocalDate day) {
        JsonNode r = cb.get("/reports/cash/daily?branch_id=" + hq + "&from=" + day + "&to=" + day, ALL)
                .getBody();
        for (JsonNode row : r.get("items")) {
            if (row.get("business_date").asString().equals(day.toString())) {
                return row;
            }
        }
        return null;
    }

    @Test
    void shopCashIsTheDefaultAndPostsAsBefore() {
        ResponseEntity<JsonNode> r = expense(rent, 3_000, d1, null, ALL);

        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(r.getBody().get("paid_from").asString()).isEqualTo("cash");
        assertThat(cb.accountMovement("cash_on_hand", hq)).isEqualTo(47_000);
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(10_000);
        assertThat(dailyRow(d1).get("expenses_minor").asLong()).isEqualTo(3_000);

        ResponseEntity<JsonNode> named = expense(rent, 1_000, d1, "cash", ALL);
        assertThat(named.getBody().get("paid_from").asString()).isEqualTo("cash");
        assertThat(cb.accountMovement("cash_on_hand", hq)).isEqualTo(46_000);
    }

    @Test
    void shopSavingsCreditsTheReserveLeavesTheDrawerAndAVoidPutsItBack() {
        ResponseEntity<JsonNode> r = expense(rent, 4_000, d2, "savings", ALL);

        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(r.getBody().get("paid_from").asString()).isEqualTo("savings");
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(6_000);
        assertThat(cb.accountMovement("cash_on_hand", hq)).isEqualTo(50_000);
        assertThat(cb.accountMovement("operating_expenses", hq)).isEqualTo(4_000);
        // The drawer cash book has no line for it: no row for d2 at all, as no cash moved that day.
        assertThat(dailyRow(d2)).isNull();
        JsonNode listed = cb.get("/expenses", ALL).getBody().get("items").get(0);
        assertThat(listed.get("paid_from").asString()).isEqualTo("savings");
        // Issue #1132 (ADR-166): the void corrects d2, the day it is dated.
        assertThat(listed.get("void_lands_on").asString()).isEqualTo(d2.toString());

        UUID id = RetailTestSupport.id(r);
        assertThat(cb.voidIt("/expenses/" + id, "Entered twice", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.auditPayloads("retail.expense.voided").get(0)).contains("\"reversed_on\": \"" + d2 + "\"");
        // The back-dated reversal adds no drawer line on d2 either.
        assertThat(dailyRow(d2)).isNull();

        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(10_000);
        assertThat(cb.accountMovement("operating_expenses", hq)).isZero();
        assertThat(cb.accountMovement("cash_on_hand", hq)).isEqualTo(50_000);
        // The void adds nothing to any day's cash: no expense void line, nothing more to bank.
        JsonNode today = dailyRow(LocalDate.now(com.rincoltech.bms.kernel.BusinessClock.DEFAULT_ZONE));
        if (today != null) {
            assertThat(today.get("expense_voids_minor").asLong()).isZero();
        }
    }

    @Test
    void savingsAboveTheirBalanceAreRefusedInPlainWordsAndNothingPosts() {
        ResponseEntity<JsonNode> r = expense(rent, 10_001, d2, "savings", ALL);

        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(r.getBody().get("code").asString()).isEqualTo("savings_too_small");
        assertThat(r.getBody().get("detail").asString()).contains("UGX 10,000");
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(10_000);
        assertThat(cb.accountMovement("operating_expenses", hq)).isZero();

        // Exactly the balance is allowed; before the savings day there were none, so a day earlier is refused.
        assertThat(expense(rent, 10_000, d2, "savings", ALL).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(expense(rent, 1, daysAgo(4), "savings", ALL)
                        .getBody()
                        .get("code")
                        .asString())
                .isEqualTo("savings_too_small");
    }

    @Test
    void theBankIsCreditedRefusedAboveItsBalanceAndAVoidPutsItBack() {
        assertThat(cb.post(
                                "/bankings",
                                Map.of("branch_id", hq, "business_date", d1.toString(), "amount_minor", 20_000),
                                ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        assertThat(cb.accountMovement("cash_on_hand", hq)).isEqualTo(30_000);

        ResponseEntity<JsonNode> over = expense(salary, 20_001, d2, "bank", ALL);
        assertThat(over.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(over.getBody().get("code").asString()).isEqualTo("bank_too_small");
        assertThat(over.getBody().get("detail").asString()).contains("UGX 20,000");

        ResponseEntity<JsonNode> r = expense(salary, 8_000, d2, "bank", ALL);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(r.getBody().get("paid_from").asString()).isEqualTo("bank");
        assertThat(cb.accountMovement("bank", hq)).isEqualTo(12_000);
        assertThat(cb.accountMovement("cash_on_hand", hq)).isEqualTo(30_000);
        assertThat(dailyRow(d2)).isNull();
        assertThat(r.getBody().get("void_lands_on").asString()).isEqualTo(d2.toString());

        assertThat(cb.voidIt("/expenses/" + RetailTestSupport.id(r), "Typed wrong", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.accountMovement("bank", hq)).isEqualTo(20_000);
        assertThat(cb.accountMovement("operating_expenses", hq)).isZero();
        assertThat(cb.auditPayloads("retail.expense.voided").get(0)).contains("\"reversed_on\": \"" + d2 + "\"");
        assertThat(dailyRow(d2)).isNull();
    }

    /**
     * ADR-166 decision 1: the drawer's banking is not about money that never passed through it. On a banked day a cash
     * expense's void is corrected today, while a savings or bank expense's void is still corrected on its own day.
     */
    @Test
    void aBankedDayStillTakesTheVoidOfASavingsOrBankExpenseButNotOfACashOne() {
        assertThat(cb.post(
                                "/bankings",
                                Map.of("branch_id", hq, "business_date", d1.toString(), "amount_minor", 20_000),
                                ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        LocalDate today = LocalDate.now(com.rincoltech.bms.kernel.BusinessClock.DEFAULT_ZONE);

        ResponseEntity<JsonNode> fromSavings = expense(rent, 2_000, d1, "savings", ALL);
        ResponseEntity<JsonNode> fromBank = expense(salary, 3_000, d1, "bank", ALL);
        ResponseEntity<JsonNode> fromCash = expense(rent, 1_000, d1, "cash", ALL);
        assertThat(fromSavings.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(fromBank.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(fromCash.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(fromSavings.getBody().get("void_lands_on").asString()).isEqualTo(d1.toString());
        assertThat(fromBank.getBody().get("void_lands_on").asString()).isEqualTo(d1.toString());
        assertThat(fromCash.getBody().get("void_lands_on").asString()).isEqualTo(today.toString());

        assertThat(cb.voidIt("/expenses/" + RetailTestSupport.id(fromSavings), "Typed wrong", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.voidIt("/expenses/" + RetailTestSupport.id(fromBank), "Typed wrong", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.voidIt("/expenses/" + RetailTestSupport.id(fromCash), "Typed wrong", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);

        java.util.List<String> audits = cb.auditPayloads("retail.expense.voided");
        assertThat(audits).hasSize(3);
        assertThat(audits.stream().filter(a -> a.contains("\"reversed_on\": \"" + d1 + "\"")))
                .hasSize(2);
        assertThat(audits.stream().filter(a -> a.contains("\"reversed_on\": \"" + today + "\"")))
                .hasSize(1);
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(10_000);
        assertThat(cb.accountMovement("bank", hq)).isEqualTo(20_000);
        assertThat(cb.accountMovement("operating_expenses", hq)).isZero();
    }

    @Test
    void savingsNeedProfitAccessTheBankTheWithdrawalPermissionAndAnUnknownSourceIsRefused() {
        // CASHBOOK_ADMIN holds retail.withdrawal.record but not retail.profit.read.
        ResponseEntity<JsonNode> savings = expense(rent, 1_000, d2, "savings", CASHBOOK_ADMIN);
        assertThat(savings.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(savings.getBody().get("code").asString()).isEqualTo("paid_from_not_allowed");

        String noWithdrawal = CashbookTestSupport.CASHBOOK_SALES + ",retail.entry.backdate";
        ResponseEntity<JsonNode> bank = expense(rent, 1_000, d2, "bank", noWithdrawal);
        assertThat(bank.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(bank.getBody().get("code").asString()).isEqualTo("paid_from_not_allowed");

        ResponseEntity<JsonNode> odd = expense(rent, 1_000, d2, "mobile_money", ALL);
        assertThat(odd.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(odd.getBody().get("errors").get(0).get("field").asString()).isEqualTo("paid_from");
        assertThat(cb.accountMovement("operating_expenses", hq)).isZero();
    }

    @Test
    void theOwnersCaseRentAndSalaryFromSavingsLeaveTheDrawerAndStillCountAsExpenses() {
        // The shape of issue #1134 with fabricated amounts: the month's rent and salary paid from the savings set
        // aside.
        JsonNode before = dailyRow(d1);
        long cashBefore = cb.cashOnHand(hq, d2);

        assertThat(expense(rent, 4_000, d2, "savings", ALL).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(expense(salary, 5_000, d2, "savings", ALL).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // The drawer cash book is unchanged: same cash on hand, d1's closing as before, no line on d2.
        assertThat(cb.cashOnHand(hq, d2)).isEqualTo(cashBefore);
        assertThat(dailyRow(d1).get("closing_minor").asLong())
                .isEqualTo(before.get("closing_minor").asLong());
        assertThat(dailyRow(d2)).isNull();
        // The savings are lower by the 9,000 spent, and the savings report says where it went.
        JsonNode report = cb.get("/reports/cash/savings?branch_id=" + hq + "&from=" + d1 + "&to=" + d2, ALL)
                .getBody();
        assertThat(report.get("spent_minor").asLong()).isEqualTo(9_000);
        assertThat(report.get("spending")).hasSize(2);
        assertThat(report.get("balance_minor").asLong()).isEqualTo(1_000);
        // Profit counts them: the expense accounts carry 9,000, and the expenses report totals them for the period.
        assertThat(cb.accountMovement("operating_expenses", hq)).isEqualTo(9_000);
        JsonNode expenses = cb.get(
                        "/reports/cash/expenses?branch_id=" + hq + "&from=" + d2 + "&to=" + d2 + "&group_by=month", ALL)
                .getBody();
        assertThat(expenses.get("total_minor").asLong()).isEqualTo(9_000);
    }

    ResponseEntity<JsonNode> edit(UUID id, UUID[] item, long amount, String paidFrom, String perms) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", hq);
        body.put("business_date", d2.toString());
        body.put("category_id", item[0]);
        body.put("item_id", item[1]);
        body.put("amount_minor", amount);
        if (paidFrom != null) {
            body.put("paid_from", paidFrom);
        }
        return cb.post("/expenses/" + id + "/replace", body, perms);
    }

    boolean voided(UUID id) {
        for (JsonNode row :
                cb.get("/expenses?include_voided=true", ALL).getBody().get("items")) {
            if (row.get("id").asString().equals(id.toString())) {
                return row.get("voided").asBoolean();
            }
        }
        throw new AssertionError("no expense " + id);
    }

    @Test
    void anEditThatSendsNoSourceKeepsTheOneTheExpenseWasPaidFrom() {
        UUID first = RetailTestSupport.id(expense(rent, 4_000, d2, "savings", ALL));
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(6_000);

        ResponseEntity<JsonNode> r = edit(first, rent, 5_000, null, ALL);

        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(r.getBody().get("paid_from").asString()).isEqualTo("savings");
        // The old 4,000 went back to savings and the new 5,000 came out of them; the drawer never moved.
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(5_000);
        assertThat(cb.accountMovement("cash_on_hand", hq)).isEqualTo(50_000);
        assertThat(cb.accountMovement("operating_expenses", hq)).isEqualTo(5_000);
    }

    @Test
    void aPersonWhoMayNotChooseSavingsKeepsThemOnAnEditButCannotMoveTheExpenseOffThem() {
        UUID first = RetailTestSupport.id(expense(rent, 4_000, d2, "savings", ALL));

        // CASHBOOK_ADMIN may edit (record and void) but holds no retail.profit.read.
        ResponseEntity<JsonNode> moved = edit(first, rent, 4_000, "cash", CASHBOOK_ADMIN);
        assertThat(moved.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(moved.getBody().get("code").asString()).isEqualTo("paid_from_not_allowed");
        // The whole edit is one transaction: the old expense stands, its savings still spent.
        assertThat(voided(first)).isFalse();
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(6_000);
        assertThat(cb.accountMovement("cash_on_hand", hq)).isEqualTo(50_000);

        ResponseEntity<JsonNode> kept = edit(first, rent, 3_000, null, CASHBOOK_ADMIN);
        assertThat(kept.getStatusCode()).as("%s", kept.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(kept.getBody().get("paid_from").asString()).isEqualTo("savings");
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(7_000);
    }

    /**
     * Issue #1138 (ADR-166 decision 4): a savings void reversed on the record's own day lowers the reserve on every day from
     * then to today, so it is refused when any of those days would go below zero, even when today's reserve, refilled by a
     * later day's savings, would not.
     */
    @Test
    void aBackdatedSavingsVoidIsRefusedWhenAnyDayUpToTodayWouldGoBelowZero() {
        UUID savings = UUID.fromString(
                cb.get("/savings", ALL).getBody().get("items").get(0).get("id").asString());
        UUID spent = RetailTestSupport.id(expense(rent, 10_000, d2, "savings", ALL));
        LocalDate d3 = daysAgo(1);
        assertThat(cb.sale(hq, "cash", product, "40", d3).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        JsonNode s = cb.get("/savings/suggestion?branch_id=" + hq + "&date=" + d3, ALL)
                .getBody();
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", hq);
        b.put("business_date", d3.toString());
        b.put("suggestion_token", s.get("suggestion_token").asString());
        assertThat(cb.post("/savings", b, ALL).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        // Today's reserve is 10,000 (saved 10,000, spent 10,000, saved 10,000), but d2 ended at 0.
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(10_000);

        ResponseEntity<JsonNode> refused = cb.voidIt("/savings/" + savings, "Entered twice", ALL);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("savings_spent");
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(10_000);
        // With the spending voided first, no day goes below zero and the void goes through on its own day.
        assertThat(cb.voidIt("/expenses/" + spent, "Entered twice", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.voidIt("/savings/" + savings, "Entered twice", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(10_000);
    }

    @Test
    void savingsAlreadySpentCannotBeVoidedUntilTheSpendingIs() {
        UUID savings = UUID.fromString(
                cb.get("/savings", ALL).getBody().get("items").get(0).get("id").asString());
        UUID spent = RetailTestSupport.id(expense(rent, 4_000, d2, "savings", ALL));

        ResponseEntity<JsonNode> refused = cb.voidIt("/savings/" + savings, "Entered twice", ALL);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("savings_spent");
        assertThat(cb.accountMovement("savings_reserve", hq)).isEqualTo(6_000);

        assertThat(cb.voidIt("/expenses/" + spent, "Entered twice", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.voidIt("/savings/" + savings, "Entered twice", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.accountMovement("savings_reserve", hq)).isZero();
    }

    @Test
    void aBankingWhoseMoneyWasSpentFromTheBankCannotBeVoidedUntilTheSpendingIs() {
        UUID banking = RetailTestSupport.id(cb.post(
                "/bankings", Map.of("branch_id", hq, "business_date", d1.toString(), "amount_minor", 20_000), ALL));
        UUID spent = RetailTestSupport.id(expense(salary, 8_000, d2, "bank", ALL));

        ResponseEntity<JsonNode> refused = cb.voidIt("/bankings/" + banking, "Wrong slip", ALL);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("bank_spent");
        assertThat(cb.accountMovement("bank", hq)).isEqualTo(12_000);

        assertThat(cb.voidIt("/expenses/" + spent, "Typed wrong", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.voidIt("/bankings/" + banking, "Wrong slip", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.accountMovement("bank", hq)).isZero();
    }

    /**
     * ADR-167 decision 10: the bank is one balance across branches. Money one branch banked and another branch withdrew
     * cannot be taken back by voiding the banking until the withdrawal is voided.
     */
    @Test
    void aBankingVoidIsRefusedWhileAnotherBranchHasWithdrawnTheMoneyAndAllowedOnceThatIsVoided() {
        UUID other = t.secondBranch();
        UUID banking = RetailTestSupport.id(cb.post(
                "/bankings", Map.of("branch_id", hq, "business_date", d1.toString(), "amount_minor", 20_000), ALL));
        Map<String, Object> w = new LinkedHashMap<>();
        w.put("branch_id", other);
        w.put("business_date", d2.toString());
        w.put("amount_minor", 15_000);
        UUID withdrawal = RetailTestSupport.id(cb.post("/withdrawals", w, ALL));
        assertThat(cb.accountMovement("bank", hq) + cb.accountMovement("bank", other))
                .isEqualTo(5_000);

        ResponseEntity<JsonNode> refused = cb.voidIt("/bankings/" + banking, "Wrong slip", ALL);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().get("code").asString()).isEqualTo("bank_spent");
        assertThat(cb.accountMovement("bank", hq)).isEqualTo(20_000);

        assertThat(cb.voidIt("/withdrawals/" + withdrawal, "Typed wrong", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.voidIt("/bankings/" + banking, "Wrong slip", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.accountMovement("bank", hq) + cb.accountMovement("bank", other))
                .isZero();
    }

    @Test
    void aBankingVoidAndAnExpenseFromTheBankSentTogetherNeverBothPass() throws Exception {
        // The bank lock (issue #1134): whichever comes second sees the other's posting and is refused.
        UUID banking = RetailTestSupport.id(cb.post(
                "/bankings", Map.of("branch_id", hq, "business_date", d1.toString(), "amount_minor", 20_000), ALL));
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            java.util.concurrent.CountDownLatch start = new java.util.concurrent.CountDownLatch(1);
            java.util.concurrent.Future<ResponseEntity<JsonNode>> voiding = pool.submit(() -> {
                start.await();
                return cb.voidIt("/bankings/" + banking, "Wrong slip", ALL);
            });
            java.util.concurrent.Future<ResponseEntity<JsonNode>> spending = pool.submit(() -> {
                start.await();
                return expense(salary, 15_000, d2, "bank", ALL);
            });
            start.countDown();
            boolean voidPassed = voiding.get(60, java.util.concurrent.TimeUnit.SECONDS)
                    .getStatusCode()
                    .is2xxSuccessful();
            boolean spendPassed = spending.get(60, java.util.concurrent.TimeUnit.SECONDS)
                    .getStatusCode()
                    .is2xxSuccessful();
            assertThat(voidPassed && spendPassed).isFalse();
            assertThat(voidPassed || spendPassed).isTrue();
            assertThat(cb.accountMovement("bank", hq)).isGreaterThanOrEqualTo(0);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void aRefusalToSomeoneWhoMayNotChooseSavingsNeverSaysWhatTheyHold() {
        UUID first = RetailTestSupport.id(expense(rent, 4_000, d2, "savings", ALL));

        // CASHBOOK_ADMIN keeps the savings source on an edit but holds no retail.profit.read: too small, with no
        // figure.
        ResponseEntity<JsonNode> r = edit(first, rent, 20_000, null, CASHBOOK_ADMIN);

        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(r.getBody().get("code").asString()).isEqualTo("savings_too_small");
        assertThat(r.getBody().get("detail").asString())
                .contains("less than this expense")
                .doesNotContain("UGX")
                .doesNotContainPattern("\\d");
        assertThat(voided(first)).isFalse();
        // The owner is told the figure.
        assertThat(edit(first, rent, 20_000, null, ALL).getBody().get("detail").asString())
                .contains("UGX");
    }

    @Test
    void aBankingVoidIsAllowedWhenTheBankWasAlreadyBelowZero() {
        // No opening bank balance was entered: a withdrawal takes the bank below zero (a warning, as before).
        Map<String, Object> w = new LinkedHashMap<>();
        w.put("branch_id", hq);
        w.put("business_date", d1.toString());
        w.put("amount_minor", 5_000);
        assertThat(cb.post("/withdrawals", w, ALL).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        UUID banking = RetailTestSupport.id(cb.post(
                "/bankings", Map.of("branch_id", hq, "business_date", d1.toString(), "amount_minor", 2_000), ALL));
        assertThat(cb.accountMovement("bank", hq)).isEqualTo(-3_000);

        // The void does not newly push the bank below zero; it was already there, so it is not refused.
        assertThat(cb.voidIt("/bankings/" + banking, "Wrong slip", ALL).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(cb.accountMovement("bank", hq)).isEqualTo(-5_000);
    }

    /**
     * Second review of #1840: the savings or the bank hold too little when the expense is approved. Whoever asked reads only that,
     * never the balance, also when the approver may see it, and never what to enter instead.
     */
    @Test
    void anExpenseTheSavingsOrTheBankNoLongerHoldIsClosedWithTheFactAndNoBalance() {
        assertThat(cb.post(
                                "/bankings",
                                Map.of("branch_id", hq, "business_date", d1.toString(), "amount_minor", 20_000),
                                ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        closedFor("savings", 8_000, "The shop's savings hold less than this expense.");
        closedFor("bank", 15_000, "The bank holds less than this expense.");
    }

    void closedFor(String source, long amount, String whole) {
        asksApproval(true);
        ResponseEntity<JsonNode> asked = expense(rent, amount, d2, source, ALL);
        assertThat(asked.getStatusCode()).as("%s", asked.getBody()).isEqualTo(HttpStatus.ACCEPTED);
        String id = asked.getBody().get("approval_id").asString();
        asksApproval(false);
        assertThat(expense(salary, amount, d2, source, ALL).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> late = http.exchange(
                "/api/v1/approvals/" + id + "/approve",
                HttpMethod.POST,
                new HttpEntity<>(
                        Map.of("note", "Checked"),
                        new RetailTestSupport(http, t)
                                .headers(ALL + ",core.settings.manage,core.approvals.read", "*", Map.of())),
                JsonNode.class);
        assertThat(late.getStatusCode()).as("%s", late.getBody()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(late.getBody().get("detail").asString()).isEqualTo(whole);
        JsonNode closed = http.exchange(
                        "/api/v1/approvals/closed",
                        HttpMethod.GET,
                        new HttpEntity<>(cb.api.headers(CASHBOOK_ADMIN, "*", Map.of())),
                        JsonNode.class)
                .getBody()
                .get("items");
        assertThat(closed.get(0).get("id").asString()).isEqualTo(id);
        assertThat(closed.get(0).get("decision_note").asString()).isEqualTo(whole);
    }

    void asksApproval(boolean on) {
        TestDatabase.owner()
                .sql("INSERT INTO tenant_settings (id, tenant_id) VALUES (?, ?) ON CONFLICT (tenant_id) DO NOTHING")
                .params(UUID.randomUUID(), t.tenantId())
                .update();
        TestDatabase.owner()
                .sql("UPDATE tenant_settings SET settings = settings || jsonb_build_object('approval_switches',"
                        + " jsonb_build_object('retail_expense', ?)) WHERE tenant_id = ?")
                .params(on, t.tenantId())
                .update();
    }
}
