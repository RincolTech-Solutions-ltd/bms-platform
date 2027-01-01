package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.TestPropertySource;
import tools.jackson.databind.JsonNode;

/**
 * The Exports of Items, Savings accounts and Investments (issue #1317, slice 3e-3 of #1243, ADR-196 addendum): the filters
 * and the search on screen, a search run once at the request and kept only masked, the Total rows, the shops as columns for
 * the lending lists, prices only for those who may see them, and refusal at download once the shops or the rights are
 * narrowed. Every business, member, number and figure is fabricated; the business date is the movable clock's 8 October 2026.
 */
@Import(TestReports.class)
@TestPropertySource(
        properties = {
            "bms.reports.max-concurrent-runs=1",
            "bms.reports.timeout=PT30S",
            "bms.reports.runner-enabled=false",
            "bms.push.ephemeral-keys=true",
            "db-scheduler.enabled=false",
            "bms.exports.search-matches=2"
        })
class ScreenExportsSlice3e3IT extends ScreenExportsItSupport {

    static final String ITEMS = "retail.export.items";
    static final String SAVINGS = "lending.export.savings";
    static final String INVESTMENTS = "lending.export.investments";
    static final String STOCK_READ = "retail.stock.read";
    static final String PROFIT = "retail.profit.read";
    static final String SAVINGS_READ = "lending.savings.read";
    static final String INVESTMENTS_READ = "lending.investments.read";
    static final String MEMBERS_READ = "lending.members.read";
    static final String LOANS_READ = "lending.loans.read";
    static final String TWO = "Test Branch Two";
    /** A fabricated phone number of one saver. */
    static final String PHONE = "+256700123456";

    @Test
    void itemsHoldTheFiltersOnScreenAndPricesOnlyForThoseWhoMaySeeThem() throws Exception {
        TestDatabase.Fixture t = TestDatabase.tenant("sx3e3", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        api.product("SX3E3-01", 600, 1000);
        api.product("SX3E3-02", 100, 300);
        api.product("SX3E3-03", 50, 80);
        UUID owner = UUID.randomUUID();
        String full = perms(STOCK_READ, PROFIT);

        XlsxReader book = workbook(t, owner, full, ITEMS, Map.of());
        XlsxReader.Sheet items = ScreenExportsSlice2IT.sheet(book, "Items");
        assertThat(figure(items, "SX3E3-01", "Selling price (UGX)")).isEqualByComparingTo("1000");
        assertThat(figure(items, "SX3E3-01", "Buying price (UGX)")).isEqualByComparingTo("600");
        assertThat(text(book, false)).contains("SX3E3-02", "SX3E3-03", "In use", "3 items");

        // A storekeeper sees no prices, as on screen; a file with prices is refused to them at download (hidden, 404).
        String store = data(t, owner, STOCK_READ, ITEMS, Map.of());
        assertThat(store).contains("SX3E3-01").doesNotContain("Selling price", "Buying price");
        JsonNode priced = made(t, owner, full, ITEMS, Map.of());
        assertThat(downloadUrl(t, owner, STOCK_READ, priced).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);

        // Someone who may see prices but not buying prices (review of #1330): a file with buying prices is refused to
        // them
        // at download on that check alone, and their own file has the selling price and no buying price.
        String seller = perms(STOCK_READ, "retail.sale.create");
        assertThat(downloadUrl(t, owner, seller, priced).getStatusCode())
                .as("the buying price check at download, on its own")
                .isEqualTo(HttpStatus.NOT_FOUND);
        XlsxReader selling = workbook(t, owner, seller, ITEMS, Map.of());
        assertThat(figure(ScreenExportsSlice2IT.sheet(selling, "Items"), "SX3E3-01", "Selling price (UGX)"))
                .isEqualByComparingTo("1000");
        assertThat(text(selling, false)).doesNotContain("Buying price");

        // Issue #1652, ADR-247: buying prices without profit, on top of a role that sees selling prices.
        String costs = perms(STOCK_READ, "retail.sale.create", "retail.cost.read");
        assertThat(downloadUrl(t, owner, costs, priced).getStatusCode()).isEqualTo(HttpStatus.OK);
        XlsxReader paid = workbook(t, UUID.randomUUID(), costs, ITEMS, Map.of());
        assertThat(figure(ScreenExportsSlice2IT.sheet(paid, "Items"), "SX3E3-01", "Buying price (UGX)"))
                .isEqualByComparingTo("600");
        assertThat(data(t, UUID.randomUUID(), perms(STOCK_READ, "retail.cost.read"), ITEMS, Map.of()))
                .doesNotContain("Selling price", "Buying price");

        // A search by code: run at the request, kept only masked, in the stored run, the audit rows and the Parameters
        // sheet as in the answer (review of #1330).
        JsonNode file = made(t, owner, full, ITEMS, params("q", "SX3E3-02"));
        assertThat(file.toString()).doesNotContain("SX3E3-02");
        XlsxReader searched = workbook(t, owner, full, file);
        assertThat(text(searched, false)).contains("SX3E3-02").doesNotContain("SX3E3-01", "SX3E3-03");
        assertThat(ScreenExportsSlice3gIT.text(ScreenExportsSlice2IT.sheet(searched, XlsxWriter.ABOUT)))
                .contains("****3-02")
                .doesNotContain("SX3E3-02");
        assertThat(ScreenExportsSlice3e2IT.stored(t, file)).contains("****3-02").doesNotContain("SX3E3-02");
        ResponseEntity<JsonNode> wide = ask(t, owner, full, ITEMS, params("q", "SX3E3"));
        assertThat(wide.getStatusCode().value()).as("%s", wide.getBody()).isEqualTo(422);
        assertThat(wide.getBody().get("code").asString()).isEqualTo("search_too_wide");
        // Items switched off only: none here.
        assertThat(data(t, owner, full, ITEMS, params("active", "false"))).doesNotContain("SX3E3-01");
        assertThat(ask(t, owner, "retail.sale.read", ITEMS, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
    }

    /** A lending tenant: a member at each of the two shops and one more at the head office, each with a phone. */
    record Lending(TestDatabase.Fixture t, UUID alpha, UUID beta, UUID gamma) {}

    Lending lending() {
        TestDatabase.Fixture t = tenant(true);
        UUID alpha = member(t, t.headOffice(), "M3E301", "Test Saver Alpha", PHONE);
        UUID beta = member(t, t.secondBranch(), "M3E302", "Test Saver Beta", "+256700000302");
        UUID gamma = member(t, t.headOffice(), "M3E303", "Test Saver Gamma", "+256700000303");
        return new Lending(t, alpha, beta, gamma);
    }

    static UUID member(TestDatabase.Fixture t, UUID branch, String no, String name, String phone) {
        UUID member = UUID.randomUUID();
        String nin = "CFTEST" + String.format("%08d", NIN.incrementAndGet());
        TestDatabase.owner()
                .sql("""
                        INSERT INTO lending_members (id, tenant_id, branch_id, member_no, full_name, phone_e164, id_type,
                                                     national_id, currency, kyc_status, status, source)
                        VALUES (?, ?, ?, ?, ?, ?, 'nin', ?, 'UGX', 'incomplete', 'active', 'staff')
                        """)
                .params(member, t.tenantId(), branch, no, name, phone, nin)
                .update();
        return member;
    }

    @Test
    void savingsAccountsHoldTheStatusAndSearchOnScreenWithAColumnPerShop() throws Exception {
        Lending l = lending();
        TestDatabase.Fixture t = l.t();
        UUID product = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO lending_savings_products (id, tenant_id, code, name, currency, interest_rate_bp,"
                        + " interest_calc, interest_posting) VALUES (?, ?, 'SV3E3', 'Test Savings', 'UGX', 0, 'none',"
                        + " 'monthly')")
                .params(product, t.tenantId())
                .update();
        account(t, t.headOffice(), "SV300001", l.alpha(), product, "active", 150_000);
        account(t, t.secondBranch(), "SV300002", l.beta(), product, "active", 40_000);
        account(t, t.headOffice(), "SV300003", l.gamma(), product, "dormant", 10_000);
        UUID owner = UUID.randomUUID();
        String reader = perms(SAVINGS_READ, MEMBERS_READ);

        XlsxReader book = workbook(t, owner, reader, SAVINGS, Map.of());
        XlsxReader.Sheet accounts = ScreenExportsSlice2IT.sheet(book, "Savings accounts");
        assertThat(figure(accounts, "Total", "Balance (UGX)")).isEqualByComparingTo("200000");
        assertThat(figure(accounts, "SV300001", "Can be withdrawn (UGX)")).isEqualByComparingTo("150000");
        assertThat(text(book, false)).contains("Balances by status and shop", TWO + " (UGX)", "3 accounts");

        assertThat(data(t, owner, reader, SAVINGS, params("status", "dormant")))
                .contains("SV300003")
                .doesNotContain("SV300001", "SV300002");
        // One shop: no shop columns, and the totals by status on their own (review of #1330).
        XlsxReader oneShop = workbook(
                t,
                owner,
                reader,
                SAVINGS,
                params("branch_id", List.of(t.secondBranch().toString())));
        assertThat(text(oneShop, false)).contains("SV300002").doesNotContain("SV300001", "Balances by status and shop");
        XlsxReader.Sheet byStatus = ScreenExportsSlice2IT.sheet(oneShop, "Balances by status");
        assertThat(figure(byStatus, "Active", "Balance (UGX)")).isEqualByComparingTo("40000");
        assertThat(figure(byStatus, "Total", "Balance (UGX)")).isEqualByComparingTo("40000");

        // A search by phone: run at the request, kept only masked, in the stored run, the audit rows and the Parameters
        // sheet as in the answer (review of #1330).
        JsonNode file = made(t, owner, reader, SAVINGS, params("q", PHONE));
        assertThat(file.toString()).doesNotContain(PHONE);
        XlsxReader searched = workbook(t, owner, reader, file);
        assertThat(text(searched, false)).contains("SV300001").doesNotContain("SV300002", "SV300003");
        assertThat(ScreenExportsSlice3gIT.text(ScreenExportsSlice2IT.sheet(searched, XlsxWriter.ABOUT)))
                .contains("3456")
                .doesNotContain(PHONE);
        assertThat(ScreenExportsSlice3e2IT.stored(t, file)).contains("3456").doesNotContain(PHONE);
        // A search file is refused at download (hidden, 404) once the downloader may no longer read members.
        assertThat(downloadUrl(t, owner, perms(SAVINGS_READ), file).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);

        // Someone who may read savings but not members (review of #1330): their search matches no member's phone, so
        // the saver with that phone is not in their file.
        String savingsOnly = perms(SAVINGS_READ);
        JsonNode byPhone = made(t, owner, savingsOnly, SAVINGS, params("q", PHONE));
        assertThat(text(workbook(t, owner, savingsOnly, byPhone), false)).doesNotContain("SV300001");
        ResponseEntity<JsonNode> wide = ask(t, owner, reader, SAVINGS, params("q", "Test Saver"));
        assertThat(wide.getStatusCode().value()).as("%s", wide.getBody()).isEqualTo(422);
        assertThat(wide.getBody().get("code").asString()).isEqualTo("search_too_wide");

        assertThat(ask(t, owner, LOANS_READ, SAVINGS, Map.of()).getStatusCode().value())
                .isEqualTo(403);
        refusedOnceNarrowed(t, reader, SAVINGS, Map.of());
    }

    static void account(
            TestDatabase.Fixture t, UUID branch, String no, UUID member, UUID product, String status, long balance) {
        TestDatabase.owner()
                .sql(
                        "INSERT INTO lending_savings_accounts (id, tenant_id, branch_id, account_no, member_id, product_id,"
                                + " currency, status, balance_minor, opened_on) VALUES (gen_random_uuid(), ?, ?, ?, ?, ?, 'UGX',"
                                + " ?, ?, DATE '2026-09-01')")
                .params(t.tenantId(), branch, no, member, product, status, balance)
                .update();
    }

    @Test
    void investmentsHoldTheStatusAndSearchOnScreenWithAColumnPerShop() throws Exception {
        Lending l = lending();
        TestDatabase.Fixture t = l.t();
        UUID product = UUID.randomUUID();
        TestDatabase.owner()
                .sql("INSERT INTO lending_investment_products (id, tenant_id, code, name, currency, product_type,"
                        + " allowed_terms_months, return_rate_bp, return_method, payout_frequency, min_amount_minor,"
                        + " status) VALUES (?, ?, 'IV3E3', 'Test Fixed Deposit', 'UGX', 'fixed_term', '{12}', 1200,"
                        + " 'flat', 'at_maturity', 1000, 'active')")
                .params(product, t.tenantId())
                .update();
        investment(t, t.headOffice(), "IV300001", l.alpha(), product, "active", 500_000);
        investment(t, t.secondBranch(), "IV300002", l.beta(), product, "active", 200_000);
        investment(t, t.headOffice(), "IV300003", l.gamma(), product, "matured", 100_000);
        UUID owner = UUID.randomUUID();
        String reader = perms(INVESTMENTS_READ, MEMBERS_READ);

        XlsxReader book = workbook(t, owner, reader, INVESTMENTS, Map.of());
        XlsxReader.Sheet investments = ScreenExportsSlice2IT.sheet(book, "Investments");
        assertThat(figure(investments, "Total", "Held now (UGX)")).isEqualByComparingTo("800000");
        assertThat(text(book, false)).contains("Held by status and shop", TWO + " (UGX)", "3 investments");
        assertThat(data(t, owner, reader, INVESTMENTS, params("status", "matured")))
                .contains("IV300003")
                .doesNotContain("IV300001", "IV300002");

        // One shop: the principal held by status on its own (review of #1330).
        XlsxReader oneShop = workbook(
                t,
                owner,
                reader,
                INVESTMENTS,
                params("branch_id", List.of(t.headOffice().toString())));
        XlsxReader.Sheet byStatus = ScreenExportsSlice2IT.sheet(oneShop, "Held by status");
        assertThat(figure(byStatus, "Active", "Held now (UGX)")).isEqualByComparingTo("500000");
        assertThat(figure(byStatus, "Matured", "Held now (UGX)")).isEqualByComparingTo("100000");
        assertThat(figure(byStatus, "Total", "Held now (UGX)")).isEqualByComparingTo("600000");

        JsonNode file = made(t, owner, reader, INVESTMENTS, params("q", PHONE));
        assertThat(file.toString()).doesNotContain(PHONE);
        XlsxReader searched = workbook(t, owner, reader, file);
        assertThat(text(searched, false)).contains("IV300001").doesNotContain("IV300002", "IV300003");
        assertThat(ScreenExportsSlice3gIT.text(ScreenExportsSlice2IT.sheet(searched, XlsxWriter.ABOUT)))
                .contains("3456")
                .doesNotContain(PHONE);
        assertThat(ScreenExportsSlice3e2IT.stored(t, file)).contains("3456").doesNotContain(PHONE);
        assertThat(downloadUrl(t, owner, perms(INVESTMENTS_READ), file).getStatusCode())
                .as("a search file, once member access is gone")
                .isEqualTo(HttpStatus.NOT_FOUND);
        ResponseEntity<JsonNode> wide = ask(t, owner, reader, INVESTMENTS, params("q", "Test Saver"));
        assertThat(wide.getStatusCode().value()).as("%s", wide.getBody()).isEqualTo(422);

        assertThat(ask(t, owner, SAVINGS_READ, INVESTMENTS, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        refusedOnceNarrowed(t, reader, INVESTMENTS, Map.of());
    }

    static void investment(
            TestDatabase.Fixture t, UUID branch, String no, UUID member, UUID product, String status, long principal) {
        TestDatabase.owner()
                .sql("INSERT INTO lending_investments (id, tenant_id, branch_id, account_no, member_id, product_id,"
                        + " currency, status, principal_minor, return_rate_bp, return_method, term_months,"
                        + " payout_frequency, product_type, early_withdrawal_allowed, channel, start_date,"
                        + " maturity_date, agreed_return_minor, principal_held_minor) VALUES (gen_random_uuid(), ?, ?,"
                        + " ?, ?, ?, 'UGX', ?, ?, 1200, 'flat', 12, 'at_maturity', 'fixed_term', false, 'staff',"
                        + " DATE '2026-01-05', DATE '2027-01-05', ?, ?)")
                .params(t.tenantId(), branch, no, member, product, status, principal, principal * 12 / 100, principal)
                .update();
    }
}
