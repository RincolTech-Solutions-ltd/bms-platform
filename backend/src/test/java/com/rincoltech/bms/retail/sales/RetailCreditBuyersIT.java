package com.rincoltech.bms.retail.sales;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static com.rincoltech.bms.retail.RetailTestSupport.SALES;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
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
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Who owes on credit sales (issue #1509): one row a buyer with the late first, the parts counted whole whatever page is asked for,
 * the search, the branch scope, a seller's own debts only, and tenant isolation. One unit sells for 2,000. Names are fabricated.
 */
class RetailCreditBuyersIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID product;
    LocalDate today;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-owe", false, true);
        api = new RetailTestSupport(http, t);
        product = api.product("OWE-1", 1_500, 2_000);
        api.stockUp(t.headOffice(), product, "200");
        api.stockUp(t.secondBranch(), product, "200");
        today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
    }

    UUID owe(RetailTestSupport as, UUID branch, String buyer, String qty, LocalDate due) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", branch);
        body.put("payment_method", "credit");
        body.put("sale_date", today.minusDays(40).toString());
        body.put("buyer_name", buyer);
        if (due != null) {
            body.put("due_date", due.toString());
        }
        body.put("lines", List.of(Map.of("product_id", product, "qty", qty)));
        ResponseEntity<JsonNode> r =
                as.postKeyed("/sales", body, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    void pay(UUID sale, long amount) {
        ResponseEntity<JsonNode> r = api.postKeyed(
                "/sales/" + sale + "/payments",
                Map.of("amount_minor", amount, "method", "cash"),
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    JsonNode owing(String query, String permissions, String branches) {
        ResponseEntity<JsonNode> r =
                api.call(HttpMethod.GET, "/sales/credit-buyers?" + query, null, permissions, branches, Map.of());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    static List<String> names(JsonNode answer) {
        List<String> names = new ArrayList<>();
        answer.get("items").forEach(i -> names.add(i.get("name").asString()));
        return names;
    }

    static void part(JsonNode answer, String part, long buyers, long sales, long owed) {
        JsonNode p = answer.get(part);
        assertThat(List.of(
                        p.get("buyers").asLong(),
                        p.get("sales").asLong(),
                        p.get("owed_minor").asLong()))
                .as(part)
                .containsExactly(buyers, sales, owed);
    }

    /** Test Buyer 01 owes a late 4,000 and a later 2,000; 02 is due soon, 03 later, 04 has no day; 05 has paid. */
    void arrange() {
        owe(api, t.headOffice(), "Test Buyer 01", "2", today.minusDays(12));
        owe(api, t.secondBranch(), "test buyer 01 ", "1", today.plusDays(20));
        owe(api, t.headOffice(), "Test Buyer 02", "3", today.plusDays(7));
        owe(api, t.headOffice(), "Test Buyer 03", "4", today.plusDays(8));
        owe(api, t.headOffice(), "Test Buyer 04", "1", null);
        pay(owe(api, t.headOffice(), "Test Buyer 05", "1", today.minusDays(3)), 2_000);
    }

    @Test
    void theLateComeFirstOneRowABuyer() {
        arrange();
        JsonNode all = owing("", ADMIN, "*");
        assertThat(names(all)).hasSize(4);
        assertThat(names(all).subList(1, 4)).containsExactly("Test Buyer 02", "Test Buyer 03", "Test Buyer 04");
        JsonNode first = all.get("items").get(0);
        assertThat(first.get("sales_count").asLong()).isEqualTo(2);
        assertThat(first.get("owed_minor").asLong()).isEqualTo(6_000);
        assertThat(first.get("late_minor").asLong()).isEqualTo(4_000);
        assertThat(first.get("days_left").asInt()).isEqualTo(-12);
        assertThat(first.get("due_date").asString())
                .isEqualTo(today.minusDays(12).toString());
        assertThat(all.get("items").get(3).has("due_date")).isFalse();
        part(all, "all", 4, 5, 22_000);
        part(all, "late", 1, 2, 6_000);
        part(all, "soon", 1, 1, 6_000);
        part(all, "later", 2, 2, 10_000);
        // The money by its own due date: buyer 01's 2,000 is later though the buyer is late, and the three add up.
        assertThat(all.get("late_minor").asLong()).isEqualTo(4_000);
        assertThat(all.get("soon_minor").asLong()).isEqualTo(6_000);
        assertThat(all.get("later_minor").asLong()).isEqualTo(12_000);
    }

    /** One debt found shows its customer with all they owe, never the found sale alone (review of #1524). */
    @Test
    void aSearchForOneSaleShowsAllItsCustomerOwes() {
        arrange();
        UUID later = owe(api, t.headOffice(), "Test Zebra Traders", "1", today.plusDays(9));
        owe(api, t.headOffice(), "Test Zebra Traders", "3", today.minusDays(5));
        String no = api.get("/sales/" + later, ADMIN).getBody().get("sale_no").asString();
        for (String query : List.of("buyer=" + no, "due=late&buyer=" + no)) {
            JsonNode found = owing(query, ADMIN, "*");
            assertThat(names(found)).as(query).containsExactly("Test Zebra Traders");
            JsonNode row = found.get("items").get(0);
            assertThat(row.get("sales_count").asLong()).isEqualTo(2);
            assertThat(row.get("owed_minor").asLong()).isEqualTo(8_000);
            assertThat(row.get("late_minor").asLong()).isEqualTo(6_000);
            part(found, "all", 1, 2, 8_000);
            part(found, "late", 1, 2, 8_000);
            assertThat(found.get("later_minor").asLong()).isEqualTo(2_000);
        }
        assertThat(owing("due=later&buyer=" + no, ADMIN, "*").get("items")).isEmpty();
    }

    /** The search never tells a seller of a colleague's sale: neither its amount nor that it is there. */
    @Test
    void aSellersSearchStaysInTheirOwnSales() {
        RetailTestSupport colleague = new RetailTestSupport(http, t);
        UUID theirs = owe(colleague, t.headOffice(), "Test Buyer 01", "5", today.minusDays(2));
        owe(api, t.headOffice(), "Test Buyer 01", "1", today.plusDays(2));
        String no = api.get("/sales/" + theirs, ADMIN).getBody().get("sale_no").asString();
        part(owing("buyer=" + no, SALES, "*"), "all", 0, 0, 0);
        part(owing("buyer=" + no, ADMIN, "*"), "all", 1, 2, 12_000);
    }

    @Test
    void itAgreesWithCreditControl() {
        arrange();
        JsonNode control = api.get("/reports/credit-control", ADMIN).getBody();
        JsonNode all = owing("", ADMIN, "*").get("all");
        assertThat(all.get("owed_minor").asLong())
                .isEqualTo(control.get("totals").get("owed_minor").asLong());
        assertThat(all.get("buyers").asLong())
                .isEqualTo(control.get("buyer_count").asLong());
    }

    @Test
    void aPaymentLeavesTheRestOwed() {
        UUID sale = owe(api, t.headOffice(), "Test Buyer 01", "2", today.minusDays(1));
        pay(sale, 1_500);
        JsonNode all = owing("", ADMIN, "*");
        part(all, "late", 1, 1, 2_500);
        assertThat(all.get("late_minor").asLong()).isEqualTo(2_500);
    }

    @Test
    void aPageAndAPartNeverChangeTheTotals() {
        arrange();
        JsonNode page = owing("limit=1", ADMIN, "*");
        assertThat(page.get("items")).hasSize(1);
        assertThat(page.get("has_more").asBoolean()).isTrue();
        assertThat(page.get("next_offset").asInt()).isEqualTo(1);
        part(page, "all", 4, 5, 22_000);
        JsonNode last = owing("limit=1&offset=3", ADMIN, "*");
        assertThat(names(last)).containsExactly("Test Buyer 04");
        assertThat(last.get("has_more").asBoolean()).isFalse();
        JsonNode later = owing("due=later", ADMIN, "*");
        assertThat(names(later)).containsExactly("Test Buyer 03", "Test Buyer 04");
        part(later, "all", 4, 5, 22_000);
        assertThat(api.get("/sales/credit-buyers?due=never", ADMIN).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(api.get("/sales/credit-buyers?offset=-1", ADMIN).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    @Test
    void theSearchNarrowsTheRowsAndTheTotals() {
        arrange();
        // A name whose words are in no sale number: the search reads those too.
        owe(api, t.headOffice(), "Test Zebra Traders", "3", today.plusDays(9));
        JsonNode found = owing("buyer=zebra", ADMIN, "*");
        assertThat(names(found)).containsExactly("Test Zebra Traders");
        part(found, "all", 1, 1, 6_000);
        part(found, "late", 0, 0, 0);
    }

    @Test
    void theBranchScopeNarrowsEveryFigure() {
        arrange();
        JsonNode second = owing("", ADMIN, t.secondBranch().toString());
        part(second, "all", 1, 1, 2_000);
        part(second, "late", 0, 0, 0);
        JsonNode outside =
                owing("branch_id=" + t.headOffice(), ADMIN, t.secondBranch().toString());
        part(outside, "all", 0, 0, 0);
        assertThat(outside.get("items")).isEmpty();
        assertThat(api.get("/sales/credit-buyers", "retail.stock.read").getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void aSellerIsToldOnlyWhatIsOwedOnTheirOwnSales() {
        RetailTestSupport colleague = new RetailTestSupport(http, t);
        owe(colleague, t.headOffice(), "Test Buyer 01", "5", today.minusDays(2));
        owe(api, t.headOffice(), "Test Buyer 01", "1", today.plusDays(2));
        JsonNode mine = owing("", SALES, "*");
        part(mine, "all", 1, 1, 2_000);
        part(mine, "late", 0, 0, 0);
        assertThat(mine.get("covers").get("people").asString()).isEqualTo("own");
        part(owing("", ADMIN, "*"), "all", 1, 2, 12_000);
    }

    @Test
    void anotherTenantsDebtsNeverShow() {
        TestDatabase.Fixture other = TestDatabase.tenant("retail-owe-other", false, true);
        RetailTestSupport theirs = new RetailTestSupport(http, other);
        UUID item = theirs.product("OWE-9", 1_500, 2_000);
        theirs.stockUp(other.headOffice(), item, "10");
        ResponseEntity<JsonNode> r = theirs.postKeyed(
                "/sales",
                Map.of(
                        "branch_id",
                        other.headOffice(),
                        "payment_method",
                        "credit",
                        "buyer_name",
                        "Test Buyer 77",
                        "lines",
                        List.of(Map.of("product_id", item, "qty", "1"))),
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        part(owing("", ADMIN, "*"), "all", 0, 0, 0);
    }
}
