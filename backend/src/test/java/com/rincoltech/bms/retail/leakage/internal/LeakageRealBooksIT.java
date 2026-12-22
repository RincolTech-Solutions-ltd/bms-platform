package com.rincoltech.bms.retail.leakage.internal;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import java.time.LocalDate;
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
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Where money is leaking on books made through the app's own routes (issue #1382): sales, bankings and returns as people enter them,
 * so the findings meet the shapes the services really write. The cash banked is short only when the day's bankings together are, a
 * person is named only when nobody else had the money in hand, and Explain this agrees with Business evaluation after goods come
 * back. Every amount is invented.
 */
class LeakageRealBooksIT extends IntegrationTest {

    /** A full day: two sales of 50,000 in cash. */
    static final long DAY = 100_000;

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

    void bank(CashbookTestSupport who, int daysAgo, long amount) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", hq);
        b.put("business_date", today.minusDays(daysAgo).toString());
        b.put("amount_minor", amount);
        ResponseEntity<JsonNode> r = who.post("/bankings", b, ALL);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    /** The sentences of the findings on cash banked short, a person's or the shop's. */
    List<String> shortages() {
        ResponseEntity<JsonNode> r = one.get("/leakage", ALL);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        List<String> out = new ArrayList<>();
        for (JsonNode f : r.getBody().get("findings")) {
            if (f.get("kind").asString().endsWith("cash_short")) {
                out.add(f.get("kind").asString() + ": " + f.get("sentence").asString());
            }
        }
        return out;
    }

    @Test
    void aDayBankedInTwoPartsIsNotShort() {
        for (int ago = 9; ago >= 2; ago--) {
            sell(one, ago);
            bank(one, ago, 60_000);
            bank(one, ago, 40_000);
        }
        assertThat(shortages()).isEmpty();
    }

    @Test
    void aRealShortageIsTheOnePersonsWhoSoldAndBankedAloneAndALateBankingTakesItAway() {
        for (int ago = 9; ago >= 2; ago--) {
            // Seller one is alone on 9, 7, 5 and 3 days ago and short on three of them; seller two banks in full.
            boolean ones = ago % 2 == 1;
            CashbookTestSupport who = ones ? one : two;
            sell(who, ago);
            bank(who, ago, ones && ago > 3 ? DAY - 30_000 : DAY);
        }
        assertThat(shortages())
                .containsExactly(
                        "seller_cash_short: Head Office: on 3 of the 4 days Test Seller One alone took cash and did"
                                + " the banking in the last 12 weeks, the cash banked was short by UGX 90,000 in all; on the other"
                                + " banked days it was short 0% of the time.");

        // The rest of one day is banked late, for that day: two short days are too few to tell.
        bank(two, 9, 30_000);
        assertThat(shortages()).isEmpty();
    }

    @Test
    void whenAnotherPersonBanksTheMoneyOnlyTheShopIsNamed() {
        for (int ago = 9; ago >= 2; ago--) {
            sell(one, ago);
            bank(two, ago, ago > 6 ? DAY - 30_000 : DAY);
        }
        assertThat(shortages())
                .containsExactly(
                        "cash_short: Head Office: on 3 of the 8 banked days in the last 12 weeks, the cash banked was"
                                + " short by UGX 90,000 in all.");
    }

    @Test
    void whatALaterDayBanksAboveItsOwnMakesUpAnEarlierShortDay() {
        for (int ago = 9; ago >= 2; ago--) {
            sell(one, ago);
            bank(two, ago, ago > 6 ? DAY - 30_000 : ago == 4 ? DAY + 90_000 : DAY);
        }
        assertThat(shortages()).isEmpty();
    }

    @Test
    void todaysShopIsStillOpenAndNeverShort() {
        for (int ago = 3; ago >= 0; ago--) {
            sell(one, ago);
            bank(two, ago, ago > 1 ? DAY - 30_000 : 10_000);
        }
        // Three finished days are short, by 30,000, 30,000 and 90,000; today's 90,000 is not one of them.
        assertThat(shortages())
                .containsExactly(
                        "cash_short: Head Office: on 3 of the 3 banked days in the last 12 weeks, the cash banked was"
                                + " short by UGX 150,000 in all.");
    }

    /** The text says the sales and the profit that Business evaluation shows for the same days, goods taken back included. */
    @Test
    void explainThisAgreesWithBusinessEvaluationAfterAReturn() {
        UUID sale = sell(one, 5);
        sell(one, 4);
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

    private static String ugx(JsonNode period, String field) {
        return String.format(Locale.ROOT, "UGX %,d", period.get(field).asLong());
    }
}
