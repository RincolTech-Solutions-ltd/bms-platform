package com.rincoltech.bms.retail.cashbook;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.CASHIER;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1146 (ADR-172, FR-RET-123) on a fixed clock, 15 Dec 2026 at 09:00 in Kampala: {@code GET
 * /retail/reports/cash/why} says why a shop's cash looks wrong, with the cash book's permissions, and the daily summary
 * marks the same days. Fabricated names and amounts.
 */
@Import(RetailCashGapIT.FixedClock.class)
class RetailCashGapIT extends IntegrationTest {

    /** 2026-12-15 09:00 in Kampala. */
    static final Instant NOW = Instant.parse("2026-12-15T06:00:00Z");

    static final LocalDate RENT_DAY = LocalDate.of(2026, 12, 10);
    static final LocalDate YESTERDAY = LocalDate.of(2026, 12, 14);
    static final LocalDate TODAY = LocalDate.of(2026, 12, 15);

    @TestConfiguration
    static class FixedClock {
        @Bean
        @Primary
        Clock fixedClock() {
            return Clock.fixed(NOW, ZoneOffset.UTC);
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

    @BeforeEach
    void setUp() {
        assertThat(clock.today(BusinessClock.DEFAULT_ZONE)).isEqualTo(TODAY);
        t = TestDatabase.tenant("cb-why", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        product = cb.api.product("LAMP-3", 1_000, 1_500);
        cb.api.stockUp(hq, product, "100");
        rent = cb.categoryWithItem("Premises", "Shop rent", false);
    }

    JsonNode why(LocalDate date, String perms) {
        ResponseEntity<JsonNode> r = cb.get("/reports/cash/why?branch_id=" + hq + "&date=" + date, perms);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    static List<String> codes(JsonNode list) {
        List<String> out = new ArrayList<>();
        list.forEach(n -> out.add(n.get("code").asString()));
        return out;
    }

    @Test
    void rentPaidFromSavingsButSavedAsCashIsTheTopCauseOfAnOpeningBelowZero() {
        UUID expense = RetailTestSupport.id(cb.expense(hq, rent[0], rent[1], 400_000, RENT_DAY));
        assertThat(cb.sale(hq, "cash", product, "2", YESTERDAY).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        JsonNode body = why(YESTERDAY, ALL);

        assertThat(body.get("branch_id").asString()).isEqualTo(hq.toString());
        assertThat(codes(body.get("signals"))).containsExactly("opening_below_zero");
        JsonNode signal = body.get("signals").get(0);
        assertThat(signal.get("amount_minor").asLong()).isEqualTo(-400_000);
        assertThat(signal.get("since").asString()).isEqualTo(RENT_DAY.toString());
        JsonNode top = body.get("causes").get(0);
        assertThat(top.get("code").asString()).isEqualTo("cash_expense_on_small_day");
        assertThat(top.get("record_kind").asString()).isEqualTo("expense");
        assertThat(top.get("record_id").asString()).isEqualTo(expense.toString());
        assertThat(top.get("words").asString())
                .isEqualTo("An expense of UGX 400,000 (Shop rent) on 10 Dec 2026 is saved as paid from shop cash, but"
                        + " the shop took no cash that day. If savings or the bank paid it, change Paid from.");
        // Entered on a later day than the one it is dated: listed too, after the rule that matched it better.
        assertThat(codes(body.get("causes"))).contains("entered_late");

        // The daily summary marks the same day, and not the day the expense was entered for, whose opening was zero.
        JsonNode daily = cb.get("/reports/cash/daily?branch_id=" + hq + "&from=" + RENT_DAY + "&to=" + YESTERDAY, ALL)
                .getBody();
        for (JsonNode row : daily.get("items")) {
            List<String> checks = new ArrayList<>();
            row.get("checks").forEach(c -> checks.add(c.asString()));
            if (row.get("business_date").asString().equals(YESTERDAY.toString())) {
                assertThat(checks).containsExactly("opening_below_zero");
            } else {
                assertThat(checks).doesNotContain("opening_below_zero");
            }
        }
    }

    /** Through the real read: a banking of the imported history is named, on the page as in the rules. */
    @Test
    void aBankingOfTheImportedHistoryIsNamedAndNotDenied() {
        LocalDate imported = LocalDate.of(2026, 12, 9);
        assertThat(cb.sale(hq, "cash", product, "2", RENT_DAY).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(cb.sale(hq, "cash", product, "1", YESTERDAY).getStatusCode()).isEqualTo(HttpStatus.CREATED);
        TestDatabase.owner()
                .sql("""
                        INSERT INTO retail_cash_bankings (id, tenant_id, branch_id, business_date, amount_minor, currency,
                            expected_minor, banked_at, recorded_by, historical)
                        VALUES (?, ?, ?, ?, 5000, 'UGX', 5000, now(), ?, true)
                        """)
                .params(UUID.randomUUID(), t.tenantId(), hq, java.sql.Date.valueOf(imported), cb.api.userId())
                .update();

        JsonNode body = why(YESTERDAY, ALL);

        JsonNode cause = null;
        for (JsonNode c : body.get("causes")) {
            if (c.get("code").asString().equals("banking_not_recorded")) {
                cause = c;
            }
        }
        assertThat(cause).as("%s", body).isNotNull();
        assertThat(cause.get("words").asString())
                .startsWith("By 14 Dec 2026 nothing had been banked for 5 days, since 9 Dec 2026, and UGX ");
    }

    @Test
    void lessBankedThanExpectedPointsAtACashSaleOfTheSameAmountAsAMobileMoneySale() {
        JsonNode cash = cb.sale(hq, "cash", product, "2", TODAY).getBody();
        cb.sale(hq, "cash", product, "1", TODAY);
        cb.sale(hq, "mobile_money", product, "2", TODAY);
        // 4,500 in cash, 1,500 banked: 3,000 short, the total of the cash sale like the mobile money one.
        Map<String, Object> banking = new LinkedHashMap<>();
        banking.put("branch_id", hq);
        banking.put("amount_minor", 1_500);
        assertThat(cb.post("/bankings", banking, ALL).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        JsonNode body = why(TODAY, ALL);

        assertThat(codes(body.get("signals"))).containsExactly("banked_differs");
        assertThat(body.get("signals").get(0).get("amount_minor").asLong()).isEqualTo(-3_000);
        JsonNode top = body.get("causes").get(0);
        assertThat(top.get("code").asString()).isEqualTo("cash_sale_like_mobile_money");
        assertThat(top.get("record_kind").asString()).isEqualTo("sale");
        assertThat(top.get("record_id").asString()).isEqualTo(cash.get("id").asString());
    }

    @Test
    void aDayThatLooksRightHasNothingToExplain() {
        cb.sale(hq, "cash", product, "2", TODAY);
        Map<String, Object> banking = new LinkedHashMap<>();
        banking.put("branch_id", hq);
        banking.put("amount_minor", 3_000);
        assertThat(cb.post("/bankings", banking, ALL).getStatusCode()).isEqualTo(HttpStatus.CREATED);

        JsonNode body = why(TODAY, ALL);

        assertThat(body.get("signals")).isEmpty();
        assertThat(body.get("causes")).isEmpty();
    }

    @Test
    void theCashBooksPermissionsApply() {
        cb.expense(hq, rent[0], rent[1], 400_000, RENT_DAY);
        // Without retail.profit.read: every signal rests on a figure kept from the caller, so nothing is said.
        JsonNode till = why(YESTERDAY, CASHIER);
        assertThat(till.get("signals")).isEmpty();
        assertThat(till.get("causes")).isEmpty();
        // Without the cash book: refused, as the cash summary is.
        assertThat(cb.get("/reports/cash/why?branch_id=" + hq + "&date=" + YESTERDAY, RetailTestSupport.SALES)
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        // The permission is checked before any parameter: a bad date without the cash book is still 403, never 422.
        assertThat(cb.get("/reports/cash/why?branch_id=" + hq + "&date=" + TODAY.plusDays(1), RetailTestSupport.SALES)
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(cb.get("/reports/cash/why?branch_id=" + hq + "&date=not-a-day", RetailTestSupport.SALES)
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        // Another business's shop is refused, as on every cash book route, and says nothing of it: to a caller over
        // every branch it is an unknown id, the 422 field problem unknown_branch (issue #257); to a scoped caller, 404.
        TestDatabase.Fixture other = TestDatabase.tenant("cb-why-other", false, true);
        String path = "/reports/cash/why?branch_id=" + other.headOffice() + "&date=" + YESTERDAY;
        ResponseEntity<JsonNode> foreign = cb.get(path, ALL);
        assertThat(foreign.getStatusCode()).as("%s", foreign.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(foreign.getBody().get("errors").get(0).get("code").asString())
                .isEqualTo("unknown_branch");
        assertThat(foreign.getBody().has("causes")).isFalse();
        assertThat(foreign.getBody().has("signals")).isFalse();
        ResponseEntity<JsonNode> scoped = cb.get(path, ALL, hq.toString());
        assertThat(scoped.getStatusCode()).as("%s", scoped.getBody()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(scoped.getBody().get("code").asString()).isEqualTo("unknown_branch");
        // Never a day after today.
        assertThat(cb.get("/reports/cash/why?branch_id=" + hq + "&date=" + TODAY.plusDays(1), ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }
}
