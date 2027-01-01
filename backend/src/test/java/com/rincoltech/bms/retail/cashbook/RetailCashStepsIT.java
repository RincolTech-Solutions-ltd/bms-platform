package com.rincoltech.bms.retail.cashbook;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.CASHBOOK_SALES;
import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.daysAgo;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.LevelsAddUp;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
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
 * Issue #1868 (second part of #1861, ADR-259, FR-RET-158): the seven cash lists opened by their levels are added up on the server, one
 * step at a time. Every row of a step adds up to the row tapped before it, a voided record is counted apart and in no total, and a step
 * reads only what the list itself would show the caller: their business, their shops, their permissions. Fabricated names and amounts.
 */
class RetailCashStepsIT extends IntegrationTest {

    private static final String STEPS = "/reports/cash/steps";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;
    UUID br2;
    UUID fuel;
    UUID transport;
    UUID owner;
    UUID staff;
    UUID advanceToOwner;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("cb-steps", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        br2 = t.secondBranch();
        UUID[] ids = cb.categoryWithItem("Test Transport", "Test Fuel", false);
        transport = ids[0];
        fuel = ids[1];
        owner = cb.party("Test Owner 01", "owner");
        staff = cb.party("Test Staff 01", "staff");
        // Two shops, two months: 1,000 + 2,000 at head office, 4,000 at the second shop, 8,000 some forty days ago.
        created(cb.expense(hq, transport, fuel, 1_000, daysAgo(1)));
        created(cb.expense(hq, transport, fuel, 2_000, daysAgo(2)));
        created(cb.expense(br2, transport, fuel, 4_000, daysAgo(2)));
        created(cb.expense(hq, transport, fuel, 8_000, daysAgo(40)));
        for (UUID b : List.of(hq, br2)) {
            created(cb.post(
                    "/bankings",
                    Map.of("branch_id", b, "business_date", daysAgo(1).toString(), "amount_minor", 3_000),
                    ALL));
            created(cb.post(
                    "/bankings",
                    Map.of("branch_id", b, "business_date", daysAgo(35).toString(), "amount_minor", 500),
                    ALL));
            created(cb.post(
                    "/withdrawals",
                    Map.of("branch_id", b, "business_date", daysAgo(3).toString(), "amount_minor", 700),
                    ALL));
        }
        advanceToOwner = advance(hq, 50_000, owner, daysAgo(5));
        UUID toStaff = advance(br2, 30_000, staff, daysAgo(38));
        repay(advanceToOwner, hq, 4_000, daysAgo(3));
        repay(advanceToOwner, hq, 1_000, daysAgo(1));
        repay(toStaff, br2, 5_000, daysAgo(33));
    }

    static void created(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    UUID advance(UUID branch, long principal, UUID party, LocalDate on) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", branch);
        b.put("business_date", on.toString());
        b.put("party_id", party);
        b.put("principal_minor", principal);
        ResponseEntity<JsonNode> r = cb.post("/advances", b, ALL);
        created(r);
        return RetailTestSupport.id(r);
    }

    void repay(UUID advance, UUID branch, long amount, LocalDate on) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", branch);
        b.put("amount_minor", amount);
        b.put("method", "cash");
        b.put("paid_on", on.toString());
        created(cb.post("/advances/" + advance + "/repayments", b, ALL));
    }

    JsonNode steps(String query, String permissions, String branches) {
        ResponseEntity<JsonNode> r = cb.get(STEPS + "?" + query, permissions, branches);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    JsonNode steps(String query) {
        return steps(query, ALL, "*");
    }

    static JsonNode row(JsonNode step, String key) {
        for (JsonNode g : step.get("items")) {
            if (g.get("key").asString().equals(key)) {
                return g;
            }
        }
        throw new AssertionError("no row " + key + " in " + step);
    }

    static List<String> keys(JsonNode step) {
        List<String> out = new ArrayList<>();
        step.get("items").forEach(g -> out.add(g.get("key").asString()));
        return out;
    }

    static long sum(JsonNode step) {
        long total = 0;
        for (JsonNode g : step.get("items")) {
            total += g.path("total_minor").asLong();
        }
        return total;
    }

    @Test
    void theRowsOfEveryStepOfEveryListAddUpToTheRowTappedBeforeIt() {
        Map<String, String> chains = new LinkedHashMap<>();
        chains.put("expenses", "branch,year,month,category,day,item");
        chains.put("bankings", "branch,person,year,month,day");
        chains.put("withdrawals", "branch,year,month,day,person");
        chains.put("advances", "branch,year,month,day");
        chains.put("repayments", "branch,person,year,month,day");
        chains.forEach((list, chain) -> {
            int opened = LevelsAddUp.walk(
                    (level, filters) -> steps("list=" + list + "&level=" + level + "&" + filters),
                    List.of(chain.split(",")),
                    "total_minor");
            assertThat(opened).as(list).isGreaterThan(5);
        });
    }

    @Test
    void theShopsComeWithWhatEachCameToAndWhatItIsMadeOf() {
        JsonNode shops = steps("list=expenses&level=branch");
        assertThat(shops.get("list").asString()).isEqualTo("expenses");
        assertThat(shops.get("level").asString()).isEqualTo("branch");
        assertThat(shops.get("currency").asString()).isNotBlank();
        JsonNode head = row(shops, hq.toString());
        assertThat(head.get("total_minor").asLong()).isEqualTo(11_000);
        assertThat(head.get("count").asLong()).isEqualTo(3);
        assertThat(head.get("label").asString()).isNotBlank();
        assertThat(row(shops, br2.toString()).get("total_minor").asLong()).isEqualTo(4_000);

        // The months newest first, each with its first and last day, as the screen narrows the next step by them.
        JsonNode months = steps("list=expenses&level=month&branch_id=" + hq);
        JsonNode newest = months.get("items").get(0);
        assertThat(newest.get("key").asString()).isEqualTo(daysAgo(1).toString().substring(0, 7));
        assertThat(newest.get("from").asString()).endsWith("-01");
        assertThat(LocalDate.parse(newest.get("to").asString()).plusDays(1).getDayOfMonth())
                .isEqualTo(1);
        assertThat(sum(months)).isEqualTo(11_000);

        JsonNode categories = steps("list=expenses&level=category&branch_id=" + hq + "&item_id=" + fuel);
        assertThat(row(categories, transport.toString()).get("label").asString())
                .isEqualTo("Test Transport");
    }

    @Test
    void aVoidedRecordIsCountedApartAndInNoTotal() {
        JsonNode one = cb.expense(hq, transport, fuel, 600, daysAgo(1)).getBody();
        assertThat(cb.voidIt("/expenses/" + one.get("id").asString(), "Typed twice", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        JsonNode day =
                row(steps("list=expenses&level=day&branch_id=" + hq), daysAgo(1).toString());
        assertThat(day.get("total_minor").asLong()).isEqualTo(1_000);
        assertThat(day.get("count").asLong()).isEqualTo(1);
        assertThat(day.get("voided_count").asLong()).isEqualTo(1);
    }

    @Test
    void repaymentsAreDatedByTheDayTheyWerePaidAndGroupedByWhoRepaid() {
        JsonNode days = steps("list=repayments&level=day&branch_id=" + hq);
        assertThat(keys(days)).containsExactly(daysAgo(1).toString(), daysAgo(3).toString());
        JsonNode people = steps("list=repayments&level=person");
        assertThat(row(people, owner.toString()).get("label").asString()).isEqualTo("Test Owner 01");
        assertThat(row(people, owner.toString()).get("total_minor").asLong()).isEqualTo(5_000);
        assertThat(row(people, staff.toString()).get("total_minor").asLong()).isEqualTo(5_000);
    }

    @Test
    void advancesSayWhatIsStillOwedBesideWhatWasAdvanced() {
        JsonNode head = row(steps("list=advances&level=branch"), hq.toString());
        assertThat(head.get("total_minor").asLong()).isEqualTo(50_000);
        assertThat(head.get("owed_minor").asLong()).isEqualTo(45_000);
        assertThat(row(steps("list=expenses&level=branch"), hq.toString()).has("owed_minor"))
                .isFalse();
    }

    @Test
    void aPersonWithOneShopReadsThatShopAloneWhateverTheyAskFor() {
        assertThat(keys(steps("list=expenses&level=branch", ALL, hq.toString())))
                .containsExactly(hq.toString());
        assertThat(steps("list=expenses&level=year&branch_id=" + br2, ALL, hq.toString())
                        .get("items"))
                .isEmpty();
        assertThat(keys(steps("list=bankings&level=branch", CASHBOOK_SALES, br2.toString())))
                .containsExactly(br2.toString());
    }

    @Test
    void noStepReadsAnotherBusiness() {
        TestDatabase.Fixture other = TestDatabase.tenant("cb-steps-other", false, true);
        CashbookTestSupport theirs = new CashbookTestSupport(http, other);
        UUID[] ids = theirs.categoryWithItem("Test Rent", "Test Office", false);
        created(theirs.expense(other.headOffice(), ids[0], ids[1], 90_000, daysAgo(1)));

        assertThat(sum(steps("list=expenses&level=branch"))).isEqualTo(15_000);
        assertThat(keys(steps("list=expenses&level=branch")))
                .doesNotContain(other.headOffice().toString());
        // Their shop named in the address is no way in.
        assertThat(steps("list=expenses&level=year&branch_id=" + other.headOffice())
                        .get("items"))
                .isEmpty();
        JsonNode mine = theirs.get(STEPS + "?list=expenses&level=branch", ALL).getBody();
        assertThat(keys(mine)).containsExactly(other.headOffice().toString());
    }

    @Test
    void needsTheCashBookAndTheTillAsTheListsDo() {
        assertThat(cb.get(STEPS + "?list=expenses&level=branch", "retail.sale.read")
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(cb.get(STEPS + "?list=expenses&level=branch", "retail.cashbook.read")
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(cb.get(STEPS + "?list=expenses&level=branch", CASHBOOK_SALES).getStatusCode())
                .isEqualTo(HttpStatus.OK);
    }

    @Test
    void savingsShowNoTotalToAReaderWhoMayNotSeeTheAmounts() {
        JsonNode s = cb.get("/savings/suggestion?branch_id=" + hq + "&date=" + daysAgo(1), ALL)
                .getBody();
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", hq);
        b.put("business_date", daysAgo(1).toString());
        b.put("suggestion_token", s.get("suggestion_token").asString());
        created(cb.post("/savings", b, ALL));

        JsonNode full = row(steps("list=savings&level=branch"), hq.toString());
        assertThat(full.get("count").asLong()).isEqualTo(1);
        assertThat(full.has("total_minor")).isTrue();
        // The till's reader without profit read, and the owner's setting off: the count, never the amount.
        JsonNode hidden = row(
                steps("list=savings&level=branch", CASHBOOK_SALES.replace("retail.savings.record,", ""), "*"),
                hq.toString());
        assertThat(hidden.get("count").asLong()).isEqualTo(1);
        assertThat(hidden.has("total_minor")).isFalse();
    }

    // JUSTIFICATION-A3: the test the second review of #1869 asks for: the line and its list agree on a day with both
    // kinds.
    /**
     * Issue #1870 (ADR-259 item 6): a line of a Cash book day opens its list on that day and shop, and the list comes to the amount
     * tapped. The line counts only the expenses paid from the drawer and the repayments in cash, so on a day with every way of paying
     * the list narrowed by cash_only says the same as the line, in its records and on its steps.
     */
    @Test
    void aCashBookLineAndTheListItOpensComeToTheSameOnADayWithEveryWayOfPaying() {
        LocalDate day = daysAgo(1);
        Map<String, Object> bank = new LinkedHashMap<>();
        bank.put("branch_id", hq);
        bank.put("category_id", transport);
        bank.put("item_id", fuel);
        bank.put("amount_minor", 5_000);
        bank.put("business_date", day.toString());
        bank.put("paid_from", "bank");
        created(cb.post("/expenses", bank, ALL));
        Map<String, Object> phone = new LinkedHashMap<>();
        phone.put("branch_id", hq);
        phone.put("amount_minor", 2_000);
        phone.put("method", "mobile_money");
        phone.put("paid_on", day.toString());
        created(cb.post("/advances/" + advanceToOwner + "/repayments", phone, ALL));

        String on = "branch_id=" + hq + "&from=" + day + "&to=" + day;
        JsonNode line =
                cb.get("/reports/cash/daily?" + on, ALL).getBody().get("items").get(0);
        long spent = line.get("expenses_minor").asLong();
        long repaid = line.get("repayments_in_minor").asLong();
        assertThat(spent).isEqualTo(1_000);
        assertThat(repaid).isEqualTo(1_000);

        assertThat(listed("/expenses?" + on + "&cash_only=true")).isEqualTo(spent);
        assertThat(listed("/repayments?" + on + "&cash_only=true")).isEqualTo(repaid);
        assertThat(sum(steps("list=expenses&level=day&" + on + "&cash_only=true")))
                .isEqualTo(spent);
        assertThat(sum(steps("list=repayments&level=day&" + on + "&cash_only=true")))
                .isEqualTo(repaid);
        // Without it the lists hold every way of paying, as before.
        assertThat(listed("/expenses?" + on)).isEqualTo(6_000);
        assertThat(listed("/repayments?" + on)).isEqualTo(3_000);
        // A list with no way of paying has no such filter.
        assertThat(cb.get(STEPS + "?list=bankings&level=day&cash_only=true", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    /** What the records of a list come to, voided ones left out. */
    long listed(String path) {
        ResponseEntity<JsonNode> r = cb.get(path, ALL);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        long total = 0;
        for (JsonNode e : r.getBody().get("items")) {
            total += e.get("voided").asBoolean() ? 0 : e.get("amount_minor").asLong();
        }
        return total;
    }

    @Test
    void aListOrAStepItDoesNotHaveIsAFieldProblem() {
        assertThat(cb.get(STEPS + "?list=sales&level=branch", ALL).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(cb.get(STEPS + "?list=expenses&level=week", ALL).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        ResponseEntity<JsonNode> category = cb.get(STEPS + "?list=bankings&level=category", ALL);
        assertThat(category.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(category.getBody().get("errors").get(0).get("field").asString())
                .isEqualTo("level");
    }
}
