package com.rincoltech.bms.retail.leakage.internal;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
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

/**
 * Where money is leaking on books made through the app's own routes (issue #1382): sales, bankings and returns as people enter them,
 * so the findings meet the shapes the services really write. The cash banked is short only when the day's bankings together are, it is
 * told of the shop and its days and never of a person, and Explain this agrees with Business evaluation after goods come back. Every
 * amount is invented.
 */
class LeakageRealBooksIT extends IntegrationTest {

    /** A paid credit sale: two of 50,000. */
    static final long TWO = 100_000;

    /** What a shop took in cash that many days ago: no two days the same. */
    static long day(int daysAgo) {
        return 50_000L * (daysAgo + 2);
    }

    @Autowired
    TestRestTemplate http;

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
        return sell(who, daysAgo, 2);
    }

    /** The day's takings in one sale, {@link #day}. */
    UUID trade(CashbookTestSupport who, int daysAgo) {
        return sell(who, daysAgo, daysAgo + 2);
    }

    private UUID sell(CashbookTestSupport who, int daysAgo, int qty) {
        ResponseEntity<JsonNode> r = who.sale(hq, "cash", product, String.valueOf(qty), today.minusDays(daysAgo));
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

    /** The sentences of the findings on cash banked short; none of them, nor its line on top, names a person. */
    List<String> shortages() {
        ResponseEntity<JsonNode> r = one.get("/leakage", ALL + ",retail.sale.all_sellers");
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getBody().toString()).doesNotContain("Test Seller", "seller_cash_short");
        List<String> out = new ArrayList<>();
        for (JsonNode f : r.getBody().get("findings")) {
            if (f.get("kind").asString().equals("cash_short")) {
                out.add(f.get("sentence").asString());
                assertThat(f.get("link").asString()).isEqualTo("/staff/retail/cash-summary");
                assertThat(f.get("opens")).isNotEmpty();
                f.get("opens").forEach(o -> {
                    assertThat(o.get("label").asString()).endsWith(", Head Office");
                    assertThat(o.get("link").asString()).startsWith("/staff/retail/cash-summary?day=");
                });
            }
        }
        return out;
    }

    private String shortOn(long least, int... daysAgo) {
        List<LocalDate> days = Arrays.stream(daysAgo).mapToObj(today::minusDays).toList();
        return String.format(Locale.ROOT, "Head Office: at least UGX %,d that should be banked by now is not.", least)
                + " Less than the day's own amount was banked on " + days.size()
                + (days.size() == 1 ? " day (" : " days (")
                + LeakageRules.dates(days) + "). Open " + (days.size() == 1 ? "that day" : "those days")
                + " in the Cash summary to compare the cash book with the bank slips.";
    }

    @Test
    void aDayBankedInTwoPartsIsNotShort() {
        for (int ago = 9; ago >= 2; ago--) {
            trade(one, ago);
            bank(one, ago, 60_000);
            bank(one, ago, day(ago) - 60_000);
        }
        assertThat(shortages()).isEmpty();
    }

    @Test
    void aRealShortageNamesTheShopAndItsDaysAndLateBankingsTakeItAway() {
        for (int ago = 9; ago >= 2; ago--) {
            // Seller one is alone on 9, 7, 5 and 3 days ago and short on three of them; still nobody is named.
            boolean ones = ago % 2 == 1;
            CashbookTestSupport who = ones ? one : two;
            trade(who, ago);
            bank(who, ago, ones && ago > 3 ? day(ago) - 30_000 : day(ago));
        }
        assertThat(shortages()).containsExactly(shortOn(90_000, 9, 7, 5));

        // The rest of each day is banked late, for that day.
        UUID late = bank(two, 9, 30_000);
        assertThat(shortages()).containsExactly(shortOn(60_000, 7, 5));
        bank(two, 7, 30_000);
        bank(two, 5, 30_000);
        assertThat(shortages()).isEmpty();
        // One of those is voided. The day was closed, so the cash book takes the money out today: nothing is overdue
        // yet.
        ResponseEntity<JsonNode> gone = two.voidIt("/bankings/" + late, "Typed by mistake", ALL);
        assertThat(gone.getStatusCode()).as("%s", gone.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(shortages()).isEmpty();
    }

    /** Two people's short days, and one makes up some: the total falls, and it is said of no day and no person. */
    @Test
    void twoPeoplesShortDaysWithACatchUpAreToldOfTheShopOnly() {
        for (int ago = 9; ago >= 2; ago--) {
            CashbookTestSupport who = ago > 7 ? two : one;
            boolean less = ago > 7 || ago == 6 || ago == 5;
            trade(who, ago);
            bank(who, ago, day(ago) + (less ? -30_000 : ago == 3 ? 60_000 : 0));
        }
        assertThat(shortages()).containsExactly(shortOn(60_000, 9, 8, 6, 5));
    }

    /** An edited sale moves its money to the day of the edit, so the day it was made stays as it was banked. */
    @Test
    void anEditedSaleMakesNoDayShort() {
        for (int ago = 9; ago >= 2; ago--) {
            UUID sale = trade(one, ago);
            bank(two, ago, day(ago));
            if (ago > 5) {
                ResponseEntity<JsonNode> edited = two.post(
                        "/sales/" + sale + "/edit",
                        Map.of(
                                "reason",
                                "Wrong price typed",
                                "lines",
                                List.of(Map.of("line_no", 1, "unit_price_minor", 80_000))),
                        ALL);
                assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
            }
        }
        assertThat(shortages()).isEmpty();
    }

    @Test
    void cashDrawnFromTheBankAndBankedAgainHidesNoShortage() {
        for (int ago = 9; ago >= 2; ago--) {
            trade(one, ago);
            bank(two, ago, day(ago) + (ago > 6 ? -30_000 : ago == 3 ? 90_000 : 0));
            if (ago == 4) {
                money("/withdrawals", two, ago, 90_000);
            }
        }
        assertThat(shortages()).containsExactly(shortOn(90_000, 9, 8, 7));
    }

    @Test
    void eachDaysMoneyBankedTheNextMorningIsNotShort() {
        for (int ago = 9; ago >= 1; ago--) {
            trade(one, ago);
            if (ago < 9) {
                bank(two, ago, day(ago + 1));
            }
        }
        assertThat(shortages()).isEmpty();
    }

    @Test
    void moneyBankedTodayForTheDaysBeforeCountsToday() {
        for (int ago = 7; ago >= 1; ago--) {
            trade(one, ago);
            bank(two, ago, day(ago) - (ago > 4 ? 30_000 : 0));
        }
        trade(one, 0);
        // Today's own takings are not due yet.
        assertThat(shortages()).containsExactly(shortOn(90_000, 7, 6, 5));
        bank(two, 0, 90_000);
        assertThat(shortages()).isEmpty();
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
