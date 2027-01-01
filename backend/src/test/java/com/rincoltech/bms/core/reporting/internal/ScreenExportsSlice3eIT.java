package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * The Exports of How my lending is doing and of Advances' Repaid list (issue #1317, slice 3e of #1243, ADR-196 addendum), and
 * the lending registers' search limit read from {@code bms.exports.search-matches}. The lending figures are the golden
 * dataset's and are checked against the screen's own routes; every business, person and figure is fabricated. The business
 * date is the movable clock's 8 October 2026.
 */
@Import(TestReports.class)
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.push.ephemeral-keys=true",
            "db-scheduler.enabled=false",
            "bms.exports.list-rows=2",
            "bms.exports.search-matches=2"
        })
class ScreenExportsSlice3eIT extends ScreenExportsItSupport {

    static final String KEY = "lending.export.performance";
    static final String REPAYMENTS = "retail.export.repayments";
    static final String LOANS = "lending.loans.read";
    static final String MEMBERS = "lending.members.read";
    static final String CASH_READ = "retail.cashbook.read";
    static final String TILL = "retail.till.close";
    static final String TWO = "Test Branch Two";

    JsonNode screen(TestDatabase.Fixture t, UUID user, String path) {
        ResponseEntity<JsonNode> r = call(HttpMethod.GET, "/api/v1/lending/performance" + path, t, user, PORTFOLIO);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    static BigDecimal minor(JsonNode n, String field) {
        return BigDecimal.valueOf(n.get(field).asLong());
    }

    @Test
    void performanceHoldsTheLoanBookTheLevelAndTheStatementAsTheScreenShowsThem() throws Exception {
        Book book = goldenBook();
        TestDatabase.Fixture t = book.t();
        UUID owner = UUID.randomUUID();
        JsonNode cards = screen(t, owner, "/cards");
        JsonNode statement = screen(t, owner, "/statement");

        XlsxReader file = workbook(t, owner, PORTFOLIO, KEY, params("level", "month"));
        XlsxReader.Sheet bookSheet = ScreenExportsSlice2IT.sheet(file, "Loan book today");
        assertThat(figure(bookSheet, "All shops together", "Principal out on loan (UGX)"))
                .isEqualByComparingTo(minor(cards.get("together"), "principal_outstanding_minor"));
        assertThat(figure(bookSheet, "All shops together", "Still to collect (UGX)"))
                .isEqualByComparingTo(minor(cards.get("together"), "to_collect_minor"));
        JsonNode second = null;
        for (JsonNode c : cards.get("branches")) {
            if (TWO.equals(c.get("name").asString())) {
                second = c;
            }
        }
        assertThat(second).isNotNull();
        assertThat(figure(bookSheet, TWO, "Arrears (UGX)")).isEqualByComparingTo(minor(second, "arrears_minor"));
        // Each shop in its own column.
        assertThat(text(file, false)).contains("Loan book by shop", TWO + " (UGX)", "Net income by shop");
        // The level's total and the statement's net income are the screen's.
        XlsxReader.Sheet months = ScreenExportsSlice2IT.sheet(file, "Made by month");
        assertThat(figure(months, "Total", "Net income (UGX)"))
                .isEqualByComparingTo(minor(statement.get("figures"), "net_minor"));
        XlsxReader.Sheet statementSheet = ScreenExportsSlice2IT.sheet(file, "Statement");
        assertThat(figure(statementSheet, "Net income", "Amount (UGX)"))
                .isEqualByComparingTo(minor(statement.get("figures"), "net_minor"));
        assertThat(figure(statementSheet, "Arrears today", "Amount (UGX)"))
                .isEqualByComparingTo(minor(statement, "arrears_now_minor"));

        // One shop: its own book, named for the shop, no shop columns (issue #1326).
        XlsxReader one = workbook(
                t,
                owner,
                PORTFOLIO,
                KEY,
                params("branch_id", List.of(t.secondBranch().toString())));
        assertThat(figure(ScreenExportsSlice2IT.sheet(one, "Loan book today"), TWO, "Principal out on loan (UGX)"))
                .isEqualByComparingTo(minor(second, "principal_outstanding_minor"));
        assertThat(text(one, false)).doesNotContain("All shops together", "Loan book by shop", "Net income by shop");

        // A person who reads the lending reports at the head office only never gets the second shop (issue #1326).
        branches = t.headOffice().toString();
        String own = data(t, UUID.randomUUID(), PORTFOLIO, KEY, params("level", "month"));
        branches = "*";
        assertThat(own).contains("Head Office").doesNotContain(TWO, "All shops together", "Net income by shop");

        // A closed shop with nothing in the days gets no column of zeros (issue #1326).
        TestDatabase.owner()
                .sql("INSERT INTO branches (id, tenant_id, code, name, status, closed_at)"
                        + " VALUES (gen_random_uuid(), ?, 'BR3', 'Test Branch Three', 'inactive', now())")
                .param(t.tenantId())
                .update();
        assertThat(data(t, owner, PORTFOLIO, KEY, params("level", "month")))
                .contains("Net income by shop", TWO + " (UGX)")
                .doesNotContain("Test Branch Three");
        // Review of #1328: the head office and the closed shop with no loans give one shop card, named for the head
        // office, never "Your shops".
        UUID three = TestDatabase.owner()
                .sql("SELECT id FROM branches WHERE tenant_id = ? AND code = 'BR3'")
                .param(t.tenantId())
                .query(UUID.class)
                .single();
        branches = t.headOffice() + "," + three;
        XlsxReader withClosed = workbook(t, UUID.randomUUID(), PORTFOLIO, KEY, Map.of());
        branches = "*";
        assertThat(text(withClosed, false))
                .contains("Head Office")
                .doesNotContain("Your shops", "All shops together", "Loan book by shop");
        // No level: the book and the statement only.
        assertThat(data(t, owner, PORTFOLIO, KEY, Map.of())).doesNotContain("Made by");
        // A level by day needs its days; days the wrong way round are refused.
        assertThat(ask(t, owner, PORTFOLIO, KEY, params("level", "day"))
                        .getStatusCode()
                        .value())
                .isEqualTo(422);
        assertThat(ask(t, owner, PORTFOLIO, KEY, params("from", "2026-10-08", "to", "2026-10-01"))
                        .getStatusCode()
                        .value())
                .isEqualTo(422);
        assertThat(data(t, owner, PORTFOLIO, KEY, params("level", "day", "from", "2026-10-01", "to", "2026-10-08")))
                .contains("Made by day", "1 Oct 2026");

        // Not their screen without the lending reports.
        assertThat(ask(t, owner, LOANS, KEY, Map.of()).getStatusCode().value()).isEqualTo(403);
        refusedOnceNarrowed(t, PORTFOLIO, KEY, Map.of());
    }

    @Test
    void theLendingRegistersReadTheirSearchLimitFromTheSetting() throws Exception {
        Book book = goldenBook();
        TestDatabase.Fixture t = book.t();
        UUID clerk = UUID.randomUUID();
        // Seven members and seven loans match; the setting holds two here (review of #1323).
        ResponseEntity<JsonNode> members =
                ask(t, clerk, MEMBERS, "lending.export.members", params("q", "Test Borrower"));
        assertThat(members.getStatusCode().value()).as("%s", members.getBody()).isEqualTo(422);
        assertThat(members.getBody().get("code").asString()).isEqualTo("search_too_wide");
        ResponseEntity<JsonNode> loans =
                ask(t, clerk, perms(LOANS, MEMBERS), "lending.export.loans", params("q", "LN000"));
        assertThat(loans.getStatusCode().value()).as("%s", loans.getBody()).isEqualTo(422);
        assertThat(loans.getBody().get("code").asString()).isEqualTo("search_too_wide");
        // A narrow search is still made.
        assertThat(data(t, clerk, MEMBERS, "lending.export.members", params("q", "MLN0002")))
                .contains("MLN0002");
    }

    @Test
    void repaymentsHoldEveryLiveRepaymentOfTheDaysWithAColumnPerShop() throws Exception {
        TestDatabase.Fixture t = TestDatabase.tenant("sx3e", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        CashbookTestSupport cb = new CashbookTestSupport(http, t);
        UUID item = api.product("SX3E-01", 600, 1000);
        for (UUID shop : List.of(t.headOffice(), t.secondBranch())) {
            api.stockUp(shop, item, "10");
            assertThat(api.sell(shop, "cash", item, "2").getStatusCode().is2xxSuccessful())
                    .isTrue();
        }
        UUID staff = cb.party("Test Staff 01", "staff");
        UUID other = cb.party("Test Staff 02", "staff");
        JsonNode hq = advance(cb, t.headOffice(), staff, 900);
        JsonNode two = advance(cb, t.secondBranch(), other, 700);
        repay(cb, hq, t.headOffice(), 400);
        repay(cb, hq, t.headOffice(), 100);
        JsonNode mistake = repay(cb, two, t.secondBranch(), 300);
        ResponseEntity<JsonNode> voided = cb.post(
                "/advances/" + two.get("id").asString() + "/repayments/"
                        + mistake.get("id").asString() + "/void",
                Map.of("reason", "Test entered twice"),
                CashbookTestSupport.ALL);
        assertThat(voided.getStatusCode().is2xxSuccessful())
                .as("%s", voided.getBody())
                .isTrue();
        repay(cb, two, t.secondBranch(), 200);

        String till = perms(CASH_READ, TILL);
        UUID clerk = UUID.randomUUID();
        XlsxReader file = workbook(t, clerk, till, REPAYMENTS, params("level", "person"));
        XlsxReader.Sheet records = named(file, "Repayments");
        // The voided repayment is left out, as the totals leave it out.
        assertThat(rows(records).stream()
                        .filter(r -> r.containsValue("Test Staff 01") || r.containsValue("Test Staff 02"))
                        .count())
                .isEqualTo(3);
        XlsxReader.Sheet people = named(file, "Repayments by person");
        assertThat(figure(people, "Test Staff 01", "Repaid (UGX)")).isEqualByComparingTo("500");
        assertThat(figure(people, "Test Staff 02", "Repaid (UGX)")).isEqualByComparingTo("200");
        assertThat(figure(people, "Total", "Repaid (UGX)")).isEqualByComparingTo("700");
        assertThat(text(file, false)).contains("Repayments by shop", TWO + " (UGX)");

        // The shop on screen.
        assertThat(data(
                        t,
                        clerk,
                        till,
                        REPAYMENTS,
                        params("branch_id", List.of(t.headOffice().toString()))))
                .contains("Test Staff 01")
                .doesNotContain("Test Staff 02");
        // The person opened on screen, and the days (issue #1326): every repayment was made on 8 October.
        assertThat(data(t, clerk, till, REPAYMENTS, params("person_id", other.toString())))
                .contains("Test Staff 02")
                .doesNotContain("Test Staff 01");
        assertThat(data(t, clerk, till, REPAYMENTS, params("from", "2026-10-01", "to", "2026-10-07")))
                .doesNotContain("Test Staff 01", "Test Staff 02");
        assertThat(data(t, clerk, till, REPAYMENTS, params("from", "2026-10-08", "to", "2026-10-08")))
                .contains("Test Staff 01", "Test Staff 02");
        // The cash book is the till's (ADR-055).
        assertThat(ask(t, clerk, CASH_READ, REPAYMENTS, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        refusedOnceNarrowed(t, till, REPAYMENTS, Map.of());
    }

    /**
     * Issue #1870: a list a Cash book line opened is narrowed to the cash (cash_only), and its export holds what is on the screen:
     * only the expenses paid from the drawer and the repayments in cash. Without it, every way of paying, as before.
     */
    // JUSTIFICATION-A3: a new test of its own fixture; the existing repayments test counts every record and must stay
    // as it is.
    @Test
    void aListNarrowedToTheCashExportsOnlyTheCash() throws Exception {
        TestDatabase.Fixture t = TestDatabase.tenant("sx3ec", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        CashbookTestSupport cb = new CashbookTestSupport(http, t);
        UUID item = api.product("SX3EC-01", 600, 1000);
        api.stockUp(t.headOffice(), item, "10");
        assertThat(api.sell(t.headOffice(), "cash", item, "5").getStatusCode().is2xxSuccessful())
                .isTrue();
        UUID[] drawer = cb.categoryWithItem("Test Transport", "Test Drawer Fuel", false);
        UUID bankItem = RetailTestSupport.id(cb.post(
                "/expense-categories/" + drawer[0] + "/items",
                Map.of("name", "Test Bank Fuel", "requires_explanation", false),
                CashbookTestSupport.CASHBOOK_ADMIN));
        assertThat(cb.expense(t.headOffice(), drawer[0], drawer[1], 300, null)
                        .getStatusCode()
                        .is2xxSuccessful())
                .isTrue();
        // The bank pays only from what was banked.
        ResponseEntity<JsonNode> toBank = cb.post(
                "/bankings", Map.of("branch_id", t.headOffice(), "amount_minor", 1_000), CashbookTestSupport.ALL);
        assertThat(toBank.getStatusCode()).as("%s", toBank.getBody()).isEqualTo(HttpStatus.CREATED);
        Map<String, Object> bank = new LinkedHashMap<>();
        bank.put("branch_id", t.headOffice());
        bank.put("category_id", drawer[0]);
        bank.put("item_id", bankItem);
        bank.put("amount_minor", 500);
        bank.put("paid_from", "bank");
        ResponseEntity<JsonNode> banked = cb.post("/expenses", bank, CashbookTestSupport.ALL);
        assertThat(banked.getStatusCode()).as("%s", banked.getBody()).isEqualTo(HttpStatus.CREATED);
        UUID cashPayer = cb.party("Test Staff 03", "staff");
        UUID phonePayer = cb.party("Test Staff 04", "staff");
        repay(cb, advance(cb, t.headOffice(), cashPayer, 900), t.headOffice(), 400);
        JsonNode other = advance(cb, t.headOffice(), phonePayer, 700);
        Map<String, Object> phone = new LinkedHashMap<>();
        phone.put("branch_id", t.headOffice());
        phone.put("amount_minor", 200);
        phone.put("method", "mobile_money");
        ResponseEntity<JsonNode> paid =
                cb.post("/advances/" + other.get("id").asString() + "/repayments", phone, CashbookTestSupport.ALL);
        assertThat(paid.getStatusCode()).as("%s", paid.getBody()).isEqualTo(HttpStatus.CREATED);

        String till = perms(CASH_READ, TILL);
        UUID clerk = UUID.randomUUID();
        String expenses = "retail.export.expenses";
        assertThat(data(t, clerk, till, expenses, params("cash_only", "true")))
                .contains("Test Drawer Fuel")
                .doesNotContain("Test Bank Fuel");
        assertThat(data(t, clerk, till, expenses, Map.of())).contains("Test Drawer Fuel", "Test Bank Fuel");
        assertThat(data(t, clerk, till, REPAYMENTS, params("cash_only", "true")))
                .contains("Test Staff 03")
                .doesNotContain("Test Staff 04");
        assertThat(data(t, clerk, till, REPAYMENTS, Map.of())).contains("Test Staff 03", "Test Staff 04");
    }

    /** The sheet of exactly this name. */
    static XlsxReader.Sheet named(XlsxReader book, String name) {
        return book.sheets.stream()
                .filter(s -> s.name().equals(name))
                .findFirst()
                .orElseThrow(() -> new AssertionError("no sheet " + name));
    }

    static JsonNode advance(CashbookTestSupport cb, UUID shop, UUID party, long amount) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", shop);
        body.put("party_id", party);
        body.put("principal_minor", amount);
        body.put("purpose", "Test lunch");
        ResponseEntity<JsonNode> r = cb.post("/advances", body, CashbookTestSupport.ALL);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return r.getBody();
    }

    static JsonNode repay(CashbookTestSupport cb, JsonNode advance, UUID shop, long amount) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", shop);
        body.put("amount_minor", amount);
        body.put("method", "cash");
        ResponseEntity<JsonNode> r =
                cb.post("/advances/" + advance.get("id").asString() + "/repayments", body, CashbookTestSupport.ALL);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return r.getBody();
    }
}
