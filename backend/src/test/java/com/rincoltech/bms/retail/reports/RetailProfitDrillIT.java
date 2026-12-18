package com.rincoltech.bms.retail.reports;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static com.rincoltech.bms.retail.RetailTestSupport.SALES;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.function.UnaryOperator;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * The profit drill of Business evaluation (issue #1255, ADR-194, FR-RET-133), on the data of {@link AnalyticsData}: head
 * office sold 2 x ANA-1 for cash yesterday (3,000, cost 2,000) and 3 x ANA-2 on credit 10 days ago (900, cost 600), and voided
 * a sale today; branch two sold 1 x ANA-1 for cash today (1,500, cost 1,000). Sales 5,400, cost 3,600, gross profit 1,800.
 */
class RetailProfitDrillIT extends IntegrationTest {

    static final String PATH = "/reports/business-evaluation/profit";
    static final String WRITE_OFF = ",retail.credit.manage,retail.credit.write_off,core.approvals.read";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    AnalyticsData d;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-pdr", false, true);
        api = new RetailTestSupport(http, t);
        d = new AnalyticsData(t, api);
        d.products();
        d.stock();
        d.sales();
    }

    static LocalDate today() {
        return AnalyticsData.today();
    }

    JsonNode drill(String query) {
        ResponseEntity<JsonNode> r = api.get(PATH + query, ADMIN);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    static String range(LocalDate from, LocalDate to) {
        return "&from=" + from + "&to=" + to;
    }

    /** The periods' start and a figure, oldest first. */
    static Map<String, Long> by(JsonNode report, String figure) {
        Map<String, Long> out = new LinkedHashMap<>();
        report.get("periods")
                .forEach(p -> out.put(
                        p.get("start").asString(), p.get("figures").get(figure).asLong()));
        return out;
    }

    /** The day sales of AnalyticsData put into the periods {@code bucket} names, cut to {@code from}. */
    static Map<String, Long> expected(UnaryOperator<LocalDate> bucket, LocalDate from) {
        Map<LocalDate, Long> days = Map.of(
                today().minusDays(1), 3_000L,
                today().minusDays(10), 900L,
                today(), 1_500L);
        Map<String, Long> out = new TreeMap<>();
        days.forEach((day, sales) -> {
            LocalDate start = bucket.apply(day);
            out.merge((start.isBefore(from) ? from : start).toString(), sales, Long::sum);
        });
        return out;
    }

    @Test
    void frRet133TheGroupedSumsEqualTheSaleRowsAtEveryLevel() {
        LocalDate from = today().minusDays(40);
        JsonNode days = drill("?group=day" + range(from, today()));
        assertThat(days.get("group").asString()).isEqualTo("day");
        assertThat(by(days, "sales_minor")).isEqualTo(expected(x -> x, from));
        // The voided sale counts nowhere; the cost is the line snapshots.
        assertThat(by(days, "cost_minor").values().stream()
                        .mapToLong(Long::longValue)
                        .sum())
                .isEqualTo(3_600);

        // ISO weeks start on a Monday, and the first one is cut to from.
        JsonNode weeks = drill("?group=week" + range(from, today()));
        assertThat(new TreeMap<>(by(weeks, "sales_minor"))).isEqualTo(expected(x -> x.with(DayOfWeek.MONDAY), from));
        for (JsonNode p : weeks.get("periods")) {
            LocalDate start = LocalDate.parse(p.get("start").asString());
            LocalDate end = LocalDate.parse(p.get("end").asString());
            assertThat(end).isBeforeOrEqualTo(today());
            assertThat(end.getDayOfWeek() == DayOfWeek.SUNDAY || end.equals(today()))
                    .isTrue();
            assertThat(start.getDayOfWeek() == DayOfWeek.MONDAY || start.equals(from))
                    .isTrue();
        }
        JsonNode months = drill("?group=month" + range(from, today()));
        assertThat(new TreeMap<>(by(months, "sales_minor"))).isEqualTo(expected(x -> x.withDayOfMonth(1), from));

        // All: every year, no first day, no 366 day limit; the statement is the whole of it.
        JsonNode all = drill("?group=year");
        assertThat(all.has("from")).isFalse();
        assertThat(all.get("to").asString()).isEqualTo(today().toString());
        assertThat(new TreeMap<>(by(all, "sales_minor")))
                .isEqualTo(expected(x -> x.withDayOfYear(1), LocalDate.of(1900, 1, 1)));
        JsonNode whole = all.get("statement").get("figures");
        assertThat(whole.get("sales_minor").asLong()).isEqualTo(5_400);
        assertThat(whole.get("cost_minor").asLong()).isEqualTo(3_600);
        assertThat(whole.get("gross_minor").asLong()).isEqualTo(1_800);
        assertThat(whole.get("gross_margin_bp").asLong()).isEqualTo(3_333);
        assertThat(whole.get("net_minor").asLong()).isEqualTo(1_800);
        assertThat(drill("?group=year&from=" + today().minusDays(800)).get("statement"))
                .isEqualTo(all.get("statement"));

        // The same gross profit as Business evaluation's card for the same days.
        JsonNode card = api.get(
                        "/reports/business-evaluation?detail=false" + range(today().minusDays(29), today()), ADMIN)
                .getBody();
        assertThat(drill("?group=day" + range(today().minusDays(29), today()))
                        .get("statement")
                        .get("figures")
                        .get("gross_minor")
                        .asLong())
                .isEqualTo(card.get("total").get("period").get("profit_minor").asLong());
    }

    @Test
    void frRet133NetTakesOffOwnUseAndDamageBadDebtsAndExpensesEachOnItsDay() {
        // Damage: 1 x ANA-2 at its cost of 200, today at head office.
        Map<String, Object> usage = new LinkedHashMap<>();
        usage.put("branch_id", t.headOffice());
        usage.put("kind", "damaged");
        usage.put("reason", "Test water damage");
        usage.put("lines", List.of(Map.of("product_id", d.p2, "qty", "1")));
        ResponseEntity<JsonNode> used =
                api.postKeyed("/usage", usage, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(used.getStatusCode()).as("%s", used.getBody()).isEqualTo(HttpStatus.CREATED);
        // A second damage report undone: it counts nowhere.
        usage.put("reason", "Test entered by mistake");
        ResponseEntity<JsonNode> undone =
                api.postKeyed("/usage", usage, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(api.post(
                                "/usage/" + RetailTestSupport.id(undone) + "/undo",
                                Map.of("reason", "Test wrong entry"),
                                ADMIN)
                        .getStatusCode()
                        .is2xxSuccessful())
                .isTrue();

        // Expenses: 300 of rent today and a voided 5,000 that counts nowhere.
        CashbookTestSupport cb = new CashbookTestSupport(http, t);
        UUID[] rent = cb.categoryWithItem("Test Rent", "Test Shop rent", false);
        ResponseEntity<JsonNode> spent = cb.expense(t.headOffice(), rent[0], rent[1], 300, null);
        assertThat(spent.getStatusCode()).as("%s", spent.getBody()).isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> wrong = cb.expense(t.headOffice(), rent[0], rent[1], 5_000, null);
        assertThat(wrong.getStatusCode()).as("%s", wrong.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(cb.voidIt(
                                "/expenses/" + RetailTestSupport.id(wrong),
                                "Test wrong amount",
                                CashbookTestSupport.CASHBOOK_ADMIN)
                        .getStatusCode()
                        .is2xxSuccessful())
                .isTrue();

        // Bad debt: the credit sale of 10 days ago written off today, all 900 of it still owed.
        UUID credit = TestDatabase.owner()
                .sql("SELECT id FROM retail_sales WHERE tenant_id = ? AND payment_method = 'credit'")
                .param(t.tenantId())
                .query(UUID.class)
                .single();
        ResponseEntity<JsonNode> written = api.postKeyed(
                "/sales/" + credit + "/write-off",
                Map.of("reason", "Test buyer left town"),
                ADMIN + WRITE_OFF,
                "*",
                UUID.randomUUID().toString());
        assertThat(written.getStatusCode()).as("%s", written.getBody()).isEqualTo(HttpStatus.CREATED);

        JsonNode r = drill("?group=day" + range(today().minusDays(30), today()));
        JsonNode s = r.get("statement").get("figures");
        assertThat(s.get("gross_minor").asLong()).isEqualTo(1_800);
        assertThat(s.get("own_use_minor").asLong()).isEqualTo(200);
        assertThat(s.get("bad_debts_minor").asLong()).isEqualTo(900);
        assertThat(s.get("expenses_minor").asLong()).isEqualTo(300);
        assertThat(s.get("net_minor").asLong()).isEqualTo(1_800 - 200 - 900 - 300);
        assertThat(s.get("net_margin_bp").asLong()).isEqualTo(741);
        JsonNode categories = r.get("statement").get("expense_categories");
        assertThat(categories).hasSize(1);
        assertThat(categories.get(0).get("category").asString()).isEqualTo("Test Rent");
        assertThat(categories.get(0).get("amount_minor").asLong()).isEqualTo(300);
        // Written off: no longer owed.
        assertThat(r.get("statement").get("still_owed_minor").asLong()).isZero();

        // Each on its own day: today carries all three, the sale's day keeps its sales.
        assertThat(by(r, "own_use_minor").get(today().toString())).isEqualTo(200);
        assertThat(by(r, "bad_debts_minor").get(today().toString())).isEqualTo(900);
        assertThat(by(r, "expenses_minor").get(today().toString())).isEqualTo(300);
        assertThat(by(r, "net_minor").get(today().toString())).isEqualTo(500 - 200 - 900 - 300);
        assertThat(by(r, "sales_minor").get(today().minusDays(10).toString())).isEqualTo(900);
        // Branch two has none of head office's costs.
        JsonNode two = drill("?group=day&branch_id=" + t.secondBranch() + range(today().minusDays(30), today()));
        assertThat(two.get("statement").get("figures").get("net_minor").asLong())
                .isEqualTo(500);
    }

    @Test
    void frRet133ACreditSaleCountsWhenSoldAndWhatIsStillOwedIsSaidApart() {
        JsonNode before = drill("?group=day" + range(today().minusDays(30), today()));
        assertThat(before.get("statement").get("still_owed_minor").asLong()).isEqualTo(900);
        UUID credit = TestDatabase.owner()
                .sql("SELECT id FROM retail_sales WHERE tenant_id = ? AND payment_method = 'credit'")
                .param(t.tenantId())
                .query(UUID.class)
                .single();
        Map<String, Object> payment = Map.of("amount_minor", 400, "method", "cash", "paid_on", today().toString());
        ResponseEntity<JsonNode> paid = api.postKeyed(
                "/sales/" + credit + "/payments",
                payment,
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(paid.getStatusCode().is2xxSuccessful())
                .as("%s", paid.getBody())
                .isTrue();

        JsonNode after = drill("?group=day" + range(today().minusDays(30), today()));
        // The sale stays on the day it was sold; the payment adds no sale or profit on its own day.
        assertThat(by(after, "sales_minor")).isEqualTo(by(before, "sales_minor"));
        assertThat(after.get("statement").get("figures"))
                .isEqualTo(before.get("statement").get("figures"));
        assertThat(after.get("statement").get("still_owed_minor").asLong()).isEqualTo(500);
        // Only the credit sales of the range: a range without it owes nothing.
        assertThat(drill("?group=day" + range(today().minusDays(5), today()))
                        .get("statement")
                        .get("still_owed_minor")
                        .asLong())
                .isZero();
    }

    @Test
    void frRet133AnotherBusinessSeesNoneOfTheseFigures() {
        TestDatabase.Fixture other = TestDatabase.tenant("retail-pdr2", false, true);
        RetailTestSupport otherApi = new RetailTestSupport(http, other);
        ResponseEntity<JsonNode> theirs =
                otherApi.get(PATH + "?group=day" + range(today().minusDays(30), today()), ADMIN);
        assertThat(theirs.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(theirs.getBody().get("periods")).isEmpty();
        assertThat(theirs.getBody()
                        .get("statement")
                        .get("figures")
                        .get("sales_minor")
                        .asLong())
                .isZero();
        // Naming this business's shop from the other one reads nothing of it.
        ResponseEntity<JsonNode> asked = otherApi.get(PATH + "?group=year&branch_id=" + t.headOffice(), ADMIN);
        assertThat(AnalyticsData.figures(asked.getBody())).doesNotContain("3000", "900", "5400", "1800");
    }

    @Test
    void frRet133OnlyAProfitReaderAndOnlyItsShops() {
        long audit = AnalyticsData.auditRows();
        for (String permissions : new String[] {SALES, "retail.stock.read", "retail.sale.read,retail.stock.read"}) {
            ResponseEntity<JsonNode> denied = api.get(PATH, permissions);
            assertThat(denied.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
            assertThat(AnalyticsData.figures(denied.getBody())).doesNotContain("5400", "1800", "3600");
        }
        assertThat(AnalyticsData.auditRows()).isEqualTo(audit);
        assertThat(api.get(PATH, "retail.profit.read").getStatusCode()).isEqualTo(HttpStatus.OK);

        // retail.profit.read at branch two only: branch two's figures alone, even when head office is asked for.
        Map<String, String> twoOnly = Map.of("X-Dev-Scopes", "retail.profit.read=" + t.secondBranch());
        ResponseEntity<JsonNode> scoped =
                api.call(HttpMethod.GET, PATH + "?group=year", null, "retail.stock.read", "*", twoOnly);
        assertThat(scoped.getStatusCode()).as("%s", scoped.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(scoped.getBody()
                        .get("statement")
                        .get("figures")
                        .get("sales_minor")
                        .asLong())
                .isEqualTo(1_500);
        ResponseEntity<JsonNode> hq = api.call(
                HttpMethod.GET,
                PATH + "?group=year&branch_id=" + t.headOffice(),
                null,
                "retail.stock.read",
                "*",
                twoOnly);
        assertThat(hq.getBody()
                        .get("statement")
                        .get("figures")
                        .get("sales_minor")
                        .asLong())
                .isZero();
    }

    @Test
    void frRet133InputRules() {
        assertThat(api.get(PATH + "?group=quarter", ADMIN).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(api.get(PATH + "?group=day" + range(today(), today().minusDays(1)), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        // No 366 day limit: three years of days answer.
        assertThat(api.get(PATH + "?group=day" + range(today().minusDays(1_100), today()), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        // Year is the default group.
        assertThat(drill("").get("group").asString()).isEqualTo("year");
    }
}
