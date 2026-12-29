package com.rincoltech.bms.retail.leakage.internal;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.core.notifications.Outbox;
import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;

/**
 * Where money is leaking on books made through the app's own routes (issue #1382): sales, bankings and returns as people enter them,
 * so the findings meet the shapes the services really write. The cash not banked is the closing cash of the Cash summary, told of the
 * shop and never of a person, and Explain this agrees with Business evaluation after goods come back. Every amount is invented.
 */
class LeakageRealBooksIT extends IntegrationTest {

    /** A paid credit sale: two of 50,000. */
    static final long TWO = 100_000;

    @Autowired
    TestRestTemplate http;

    @Autowired
    LeakageService service;

    @Autowired
    LeakageRepository repository;

    @Autowired
    ApplicationEventPublisher events;

    @Autowired
    Outbox outbox;

    @Autowired
    CurrentTenant tenant;

    @Autowired
    BusinessClock clock;

    @Autowired
    PlatformTransactionManager transactions;

    TestDatabase.Fixture t;
    CashbookTestSupport one;
    CashbookTestSupport two;
    UUID hq;
    UUID product;
    LocalDate today;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("leak-books", false, true);
        one = new CashbookTestSupport(http, t);
        String etag = one.get("/settings/capabilities", "core.settings.manage")
                .getHeaders()
                .getETag();
        ResponseEntity<JsonNode> returns = one.api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("returns", true),
                "core.settings.manage",
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag));
        assertThat(returns.getStatusCode()).as("%s", returns.getBody()).isEqualTo(HttpStatus.OK);
        two = new CashbookTestSupport(http, t);
        user(one, "Test Seller One");
        user(two, "Test Seller Two");
        hq = t.headOffice();
        product = one.api.product("DRILL-1", 30_000, 50_000);
        one.api.stockUp(hq, product, "100");
        today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
    }

    private void user(CashbookTestSupport who, String name) {
        TestDatabase.owner()
                .sql("INSERT INTO users (id, tenant_id, kind, full_name, email, status)"
                        + " VALUES (?, ?, 'staff', ?, ?, 'active')")
                .params(who.api.userId(), t.tenantId(), name, "staff-" + who.api.userId() + "@example.test")
                .update();
    }

    UUID sell(CashbookTestSupport who, int daysAgo) {
        ResponseEntity<JsonNode> r = who.sale(hq, "cash", product, "2", today.minusDays(daysAgo));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return UUID.fromString(r.getBody().get("id").asString());
    }

    UUID bank(CashbookTestSupport who, int daysAgo, long amount) {
        return money("/bankings", who, daysAgo, amount);
    }

    private UUID money(String path, CashbookTestSupport who, int daysAgo, long amount) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", hq);
        b.put("business_date", today.minusDays(daysAgo).toString());
        b.put("amount_minor", amount);
        ResponseEntity<JsonNode> r = who.post(path, b, ALL);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return com.rincoltech.bms.retail.RetailTestSupport.id(r);
    }

    /** What is told of the cash, as "kind: sentence"; it names nobody. */
    List<String> cash() {
        ResponseEntity<JsonNode> r = one.get("/leakage", ALL + ",retail.sale.all_sellers");
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getBody().toString()).doesNotContain("Test Seller", "cash_short");
        List<String> out = new ArrayList<>();
        for (JsonNode f : r.getBody().get("findings")) {
            if (f.get("area").asString().equals("cash")) {
                out.add(f.get("kind").asString() + ": " + f.get("sentence").asString());
                assertThat(f.get("link").asString()).isEqualTo("/staff/retail/cash-summary");
            }
        }
        return out;
    }

    /** The sentence with the closing cash the Cash summary shows on its newest day. */
    private String notBanked(int lastBankedDaysAgo) {
        JsonNode days = one.get("/reports/cash/daily?from=" + today.minusDays(20) + "&to=" + today, ALL)
                .getBody()
                .get("items");
        JsonNode newest = days.get(0);
        long closing = newest.get("closing_minor").asLong()
                + newest.path("other_movements_minor").asLong();
        LocalDate last = today.minusDays(lastBankedDaysAgo);
        String pattern = last.getYear() == today.getYear() ? "d MMM" : "d MMM yyyy";
        String on = DateTimeFormatter.ofPattern(pattern, Locale.ENGLISH).format(last);
        return String.format(
                        Locale.ROOT,
                        "cash_not_banked: Head Office: by the cash book, UGX %,d in cash has not been banked.",
                        closing)
                + " The last banking recorded was on " + on
                + ". Check that the money is in the shop. If it was banked, record the banking.";
    }

    @Test
    void cashNotBankedForLongerThanTheShopsHabitIsTheClosingCashOfTheCashSummary() {
        for (int ago = 12; ago >= 1; ago--) {
            sell(one, ago);
            if (ago > 4) {
                // In two parts, by two people; only what is left of the days since counts.
                bank(one, ago, 60_000);
                bank(two, ago, 40_000);
            }
        }
        assertThat(cash()).containsExactly(notBanked(5)).allMatch(s -> s.contains("UGX 400,000"));
        // Drawn from the bank for change: that is cash in the shop too, on both screens.
        money("/withdrawals", two, 2, 50_000);
        assertThat(cash()).containsExactly(notBanked(5)).allMatch(s -> s.contains("UGX 450,000"));
        // Banked today, for whichever days.
        UUID all = bank(two, 0, 400_000);
        assertThat(cash()).isEmpty();
        ResponseEntity<JsonNode> gone = two.voidIt("/bankings/" + all, "Typed by mistake", ALL);
        assertThat(gone.getStatusCode()).as("%s", gone.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(cash()).containsExactly(notBanked(5));
    }

    @Test
    void moreThanAWeeksTakingsNotBankedIsTold() {
        for (int ago = 9; ago >= 1; ago--) {
            sell(one, ago);
            if (ago == 9) {
                bank(one, ago, 100_000);
            }
            if (ago == 2) {
                assertThat(cash()).isEmpty();
            }
        }
        assertThat(cash()).containsExactly(notBanked(9)).allMatch(s -> s.contains("UGX 800,000"));
    }

    @Test
    void eachDaysMoneyBankedTheNextMorningIsQuiet() {
        for (int ago = 9; ago >= 1; ago--) {
            sell(one, ago);
            if (ago < 9) {
                bank(two, ago, 100_000);
            }
        }
        assertThat(cash()).isEmpty();
    }

    private static final String NONE =
            "cash_no_bankings: Head Office: no banking is recorded in the app, so the cash book can't"
                    + " show how much of the cash is banked.";

    @Test
    void aShopThatNeverRecordsABankingIsToldOnlyThat() {
        for (int ago = 9; ago >= 1; ago--) {
            sell(one, ago);
        }
        assertThat(cash()).containsExactly(NONE);
    }

    /** Review of pull request #1383: what was imported says nothing of what was banked since. */
    @Test
    void aShopWithOnlyImportedBankingsIsToldThatNoneIsRecordedInTheApp() {
        for (int ago = 14; ago >= 11; ago--) {
            TestDatabase.owner()
                    .sql("""
                            INSERT INTO retail_cash_bankings (id, tenant_id, branch_id, business_date, amount_minor, currency,
                                expected_minor, banked_at, recorded_by, historical)
                            VALUES (gen_random_uuid(), ?, ?, ?, 100000, 'UGX', 100000, now(), ?, true)
                            """)
                    .params(t.tenantId(), hq, java.sql.Date.valueOf(today.minusDays(ago)), one.api.userId())
                    .update();
        }
        for (int ago = 10; ago >= 1; ago--) {
            sell(one, ago);
        }
        assertThat(cash()).containsExactly(NONE);
        // The first banking recorded in the app starts the count.
        bank(one, 9, 100_000);
        assertThat(cash()).containsExactly(notBanked(9));
    }

    @Test
    void aShopThatStoppedRecordingItsBankingsIsToldTheSumOfTheCashSummary() {
        for (int ago = 14; ago >= 1; ago--) {
            sell(one, ago);
            if (ago > 9) {
                bank(one, ago, 100_000);
            }
        }
        assertThat(cash()).containsExactly(notBanked(10));
    }

    /** Cash stays on the card; the other findings go out as before. */
    @Test
    void noCashLineReachesTheSundayNote() {
        for (int ago = 14; ago >= 1; ago--) {
            sell(one, ago);
            if (ago > 9) {
                bank(one, ago, 100_000);
            }
        }
        Map<String, Object> credit = new LinkedHashMap<>();
        credit.put("branch_id", hq);
        credit.put("payment_method", "credit");
        credit.put("sale_date", today.minusDays(12).toString());
        credit.put("due_date", today.minusDays(5).toString());
        credit.put("buyer_name", "Test Buyer 01");
        credit.put("lines", List.of(Map.of("product_id", product, "qty", "2")));
        ResponseEntity<JsonNode> sold = one.post("/sales", credit, ALL);
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);
        TestDatabase.owner()
                .sql(
                        "INSERT INTO retail_evening_settings (id, tenant_id, enabled, phones) VALUES (?, ?, true, ?::text[])")
                .params(UUID.randomUUID(), t.tenantId(), "{+256700000000}")
                .update();
        LeakageWeekly weekly = new LeakageWeekly(
                service, repository, events, outbox, tenant, clock, t.tenantId().toString());

        assertThat(cash()).hasSize(1);
        int told = TenantContext.callAs(
                t.tenantId(), () -> new TransactionTemplate(transactions).execute(s -> weekly.send()));

        String text = TestDatabase.owner()
                .sql("SELECT params->>'text' FROM notification_outbox WHERE tenant_id = ? AND channel = 'whatsapp'")
                .param(t.tenantId())
                .query(String.class)
                .single();
        assertThat(text).contains("is overdue on 1 credit sale").doesNotContain("cash");
        assertThat(told).isEqualTo((int)
                text.lines().filter(l -> l.matches("\\d\\. .*")).count());
    }

    @Test
    void cashBelowZeroIsToldAsSomethingNotRecorded() {
        sell(one, 2);
        bank(one, 1, 150_000);
        assertThat(cash())
                .containsExactly(
                        "cash_below_zero: Head Office: the cash book shows UGX 50,000 less than zero in cash, so"
                                + " something is not recorded, or recorded wrongly.");
    }

    /** The text says the sales and the profit that Business evaluation shows for the same days, goods taken back included. */
    @Test
    void explainThisAgreesWithBusinessEvaluationAfterAReturn() {
        UUID sale = sell(one, 5);
        sell(one, 4);
        giveBack(sale);

        String days = "?from=" + today.minusDays(6) + "&to=" + today;
        JsonNode shown = one.get("/reports/business-evaluation" + days, ALL)
                .getBody()
                .get("total")
                .get("period");
        assertThat(shown.get("sales_minor").asLong()).isEqualTo(150_000);
        assertThat(shown.get("profit_minor").asLong()).isEqualTo(60_000);
        JsonNode lines =
                one.get("/leakage/explain-profit" + days, ALL).getBody().get("lines");
        assertThat(lines.get(0).get("text").asString()).contains("was " + ugx(shown, "profit_minor") + " from");
        assertThat(lines.get(1).get("text").asString())
                .startsWith("Sales were " + ugx(shown, "sales_minor") + " on 2 sales,");
    }

    /** One of the two sold comes back today, paid out in cash. */
    private void giveBack(UUID sale) {
        JsonNode line = one.get("/sales/" + sale, ALL).getBody().get("lines").get(0);
        ResponseEntity<JsonNode> back = one.post(
                "/sales/" + sale + "/returns",
                Map.of(
                        "lines",
                        List.of(Map.of(
                                "sale_line_id", line.get("id").asString(),
                                "qty", "1",
                                "reason", "defective",
                                "disposition", "restock")),
                        "refund_method",
                        "cash"),
                ALL + ",retail.sale.return");
        assertThat(back.getStatusCode()).as("%s", back.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    private JsonNode explained(LocalDate from, LocalDate to) {
        return one.get("/leakage/explain-profit?from=" + from + "&to=" + to, ALL)
                .getBody()
                .get("lines");
    }

    private static List<String> kinds(JsonNode lines) {
        List<String> out = new ArrayList<>();
        lines.forEach(l -> out.add(l.get("kind").asString()));
        return out;
    }

    /** Only goods taken back in the period, and nothing sold: there is a loss to tell. */
    @Test
    void aPeriodWithOnlyAReturnIsNotEmpty() {
        giveBack(sell(one, 5));
        JsonNode lines = explained(today, today);
        assertThat(lines.get(0).get("text").asString()).startsWith("Profit from sales was a loss of UGX 20,000 from ");
    }

    /** A paid credit sale refunded in cash: credit alone does not say how the cash differs from the sales. */
    @Test
    void aCreditSaleRefundedInCashLeavesTheCreditLineOut() {
        ResponseEntity<JsonNode> old = one.sale(hq, "credit", product, "2", today.minusDays(9));
        assertThat(old.getStatusCode()).as("%s", old.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID paid = UUID.fromString(old.getBody().get("id").asString());
        assertThat(one.pay(paid, TWO, "cash", today.minusDays(8)).getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        assertThat(one.sale(hq, "credit", product, "3", today).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        sell(one, 0);
        assertThat(kinds(explained(today.minusDays(1), today))).contains("credit");
        giveBack(paid);
        assertThat(kinds(explained(today.minusDays(1), today))).doesNotContain("credit");
    }

    private static String ugx(JsonNode period, String field) {
        return String.format(Locale.ROOT, "UGX %,d", period.get(field).asLong());
    }
}
