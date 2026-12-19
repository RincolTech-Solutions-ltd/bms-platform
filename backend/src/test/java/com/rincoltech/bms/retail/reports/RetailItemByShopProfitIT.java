package com.rincoltech.bms.retail.reports;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import java.time.LocalDate;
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
 * The item by shop matrix's profit follows ADR-194 (issue #1275, ADR-197): the same gross and net profit as the profit drill
 * for the same days and shops. On the data of {@link AnalyticsData} (head office: 3,000 cash yesterday at cost 2,000 and 900 on
 * credit 10 days ago at cost 600; branch two: 1,500 today at cost 1,000), head office also has 1 x ANA-2 damaged today (200), a
 * second damage undone, 300 of rent today and a voided 5,000, and the credit sale written off today (900).
 *
 * <p>Head office: gross 3,900 - 2,600 = 1,300; after damage 1,100; net 1,100 - 900 - 300 = -100. Branch two: gross and net 500.
 * Every shop: gross 1,800, net 1,800 - 200 - 900 - 300 = 400. Every name and figure is invented.
 */
class RetailItemByShopProfitIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    AnalyticsData d;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-ibsp", false, true);
        api = new RetailTestSupport(http, t);
        d = new AnalyticsData(t, api);
        d.products();
        d.stock();
        d.sales();

        Map<String, Object> usage = new LinkedHashMap<>();
        usage.put("branch_id", t.headOffice());
        usage.put("kind", "damaged");
        usage.put("reason", "Test water damage");
        usage.put("lines", List.of(Map.of("product_id", d.p2, "qty", "1")));
        ResponseEntity<JsonNode> used =
                api.postKeyed("/usage", usage, ADMIN, "*", UUID.randomUUID().toString());
        assertThat(used.getStatusCode()).as("%s", used.getBody()).isEqualTo(HttpStatus.CREATED);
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

        UUID credit = TestDatabase.owner()
                .sql("SELECT id FROM retail_sales WHERE tenant_id = ? AND payment_method = 'credit'")
                .param(t.tenantId())
                .query(UUID.class)
                .single();
        ResponseEntity<JsonNode> written = api.postKeyed(
                "/sales/" + credit + "/write-off",
                Map.of("reason", "Test buyer left town"),
                ADMIN + RetailProfitDrillIT.WRITE_OFF,
                "*",
                UUID.randomUUID().toString());
        assertThat(written.getStatusCode()).as("%s", written.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    static String range() {
        LocalDate today = AnalyticsData.today();
        return "from=" + today.minusDays(30) + "&to=" + today;
    }

    JsonNode get(String path) {
        ResponseEntity<JsonNode> r = api.get(path, ADMIN);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    JsonNode drill(String branch) {
        return get("/reports/business-evaluation/profit?group=day&" + range()
                        + (branch == null ? "" : "&branch_id=" + branch))
                .get("statement")
                .get("figures");
    }

    @Test
    void grossAndNetProfitAreTheProfitDrills() {
        JsonNode r = get(RetailItemByShopIT.PATH + "?" + range());

        JsonNode total = r.get("total");
        JsonNode all = drill(null);
        assertThat(total.get("gross_profit_minor").asLong()).isEqualTo(1_800);
        assertThat(total.get("used_or_spoilt_cost_minor").asLong()).isEqualTo(200);
        assertThat(total.get("profit_after_damage_minor").asLong()).isEqualTo(1_600);
        assertThat(total.get("bad_debts_minor").asLong()).isEqualTo(900);
        assertThat(total.get("expenses_minor").asLong()).isEqualTo(300);
        assertThat(total.get("net_profit_minor").asLong()).isEqualTo(400);
        assertThat(total.get("sales_minor").asLong())
                .isEqualTo(all.get("sales_minor").asLong());
        assertThat(total.get("gross_profit_minor").asLong())
                .isEqualTo(all.get("gross_minor").asLong());
        assertThat(total.get("used_or_spoilt_cost_minor").asLong())
                .isEqualTo(all.get("own_use_minor").asLong());
        assertThat(total.get("bad_debts_minor").asLong())
                .isEqualTo(all.get("bad_debts_minor").asLong());
        assertThat(total.get("expenses_minor").asLong())
                .isEqualTo(all.get("expenses_minor").asLong());
        assertThat(total.get("net_profit_minor").asLong())
                .isEqualTo(all.get("net_minor").asLong());

        // Each shop's total is the drill kept to that shop.
        for (UUID shop : List.of(t.headOffice(), t.secondBranch())) {
            JsonNode cell = r.get("shop_totals").get(RetailItemByShopIT.column(r, shop));
            JsonNode one = drill(shop.toString());
            assertThat(cell.get("gross_profit_minor").asLong())
                    .as("%s", shop)
                    .isEqualTo(one.get("gross_minor").asLong());
            assertThat(cell.get("net_profit_minor").asLong())
                    .as("%s", shop)
                    .isEqualTo(one.get("net_minor").asLong());
        }
        JsonNode hq = r.get("shop_totals").get(RetailItemByShopIT.column(r, t.headOffice()));
        assertThat(hq.get("gross_profit_minor").asLong()).isEqualTo(1_300);
        assertThat(hq.get("net_profit_minor").asLong()).isEqualTo(-100);
        JsonNode two = r.get("shop_totals").get(RetailItemByShopIT.column(r, t.secondBranch()));
        assertThat(two.get("net_profit_minor").asLong()).isEqualTo(500);

        // An item stops at the profit after damage: its gross profit, less its own damage.
        JsonNode ana2 = RetailItemByShopIT.item(r, "ANA-2").get("total");
        assertThat(ana2.get("gross_profit_minor").asLong()).isEqualTo(300);
        assertThat(ana2.get("profit_after_damage_minor").asLong()).isEqualTo(100);
        assertThat(ana2.has("net_profit_minor")).isFalse();
    }
}
