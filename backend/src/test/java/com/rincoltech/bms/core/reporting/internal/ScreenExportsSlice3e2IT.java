package com.rincoltech.bms.core.reporting.internal;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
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
 * The Exports of the main lists (issue #1317, slice 3e-2 of #1243, ADR-196 addendum): Supplier invoices, Supplier payments,
 * Suppliers and the customers list. Each holds the filter and the search on screen, a search run once at the request and
 * kept only masked (in the file, the stored run and the audit rows), a Total row that leaves voided and reversed records
 * out, and is refused at download once the shops are narrowed. Every business, supplier, number and figure is fabricated;
 * the business date is the movable clock's 8 October 2026.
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
class ScreenExportsSlice3e2IT extends ScreenExportsItSupport {

    static final String SETTINGS = "core.settings.manage";
    static final String PAYABLE = "retail.payable.manage";
    static final String PAYER =
            RetailTestSupport.ADMIN + ",retail.purchase.approve," + PAYABLE + ",retail.cashbook.read";
    static final String PURCHASE = "retail.purchase.create";
    static final String PROFIT = "retail.profit.read";
    static final String SALE_READ = "retail.sale.read";
    static final String STOCK_READ = "retail.stock.read";
    static final String TWO = "Test Branch Two";
    static final String BILLS = "retail.export.supplier_bills";
    static final String PAYMENTS = "retail.export.supplier_payments";
    static final String SUPPLIERS = "retail.export.suppliers";
    static final String CUSTOMERS = "retail.export.customers";
    static final String ALPHA = "Test Supplier Alpha";
    static final String BETA = "Test Supplier Beta";
    /** A fabricated supplier's invoice number: letters and digits, so a search for it is stored masked. */
    static final String INVOICE = "INV20261041";
    /** A fabricated phone number. */
    static final String PHONE = "0700123456";

    record Biz(TestDatabase.Fixture t, RetailTestSupport api, UUID item, UUID alpha, UUID beta) {}

    /** Purchasing on, one item SX3E2-01 at 100, two suppliers. */
    Biz biz() {
        TestDatabase.Fixture t = TestDatabase.tenant("sx3e2", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        capability(api, "purchasing", true);
        UUID item = api.product("SX3E2-01", 100, 300);
        UUID alpha = RetailTestSupport.id(api.post("/suppliers", Map.of("name", ALPHA), PAYER));
        UUID beta = RetailTestSupport.id(api.post("/suppliers", Map.of("name", BETA), PAYER));
        return new Biz(t, api, item, alpha, beta);
    }

    static void capability(RetailTestSupport api, String key, boolean on) {
        String etag = api.get("/settings/capabilities", SETTINGS).getHeaders().getETag();
        ok(api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of(key, on),
                SETTINGS,
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag)));
    }

    static void ok(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode().is2xxSuccessful()).as("%s", r.getBody()).isTrue();
    }

    static JsonNode keyed(RetailTestSupport api, String path, Object body) {
        ResponseEntity<JsonNode> r =
                api.postKeyed(path, body, PAYER, "*", UUID.randomUUID().toString());
        ok(r);
        return r.getBody();
    }

    /** Goods received from the supplier at the shop, billed in full on the supplier's invoice number given. */
    static JsonNode bill(Biz b, UUID supplier, UUID shop, String qty, String ref) {
        Map<String, Object> line = Map.of("product_id", b.item(), "qty", qty, "cost_minor", 100);
        Map<String, Object> receiving = new LinkedHashMap<>();
        receiving.put("supplier_id", supplier);
        receiving.put("branch_id", shop);
        receiving.put("lines", List.of(line));
        JsonNode receipt = keyed(b.api(), "/goods-receipts", receiving);
        String receiptLine = receipt.get("lines").get(0).get("id").asString();
        Map<String, Object> billLine = Map.of("receipt_line_id", receiptLine, "qty", qty, "unit_price_minor", 100);
        Map<String, Object> bill = new LinkedHashMap<>();
        bill.put("supplier_id", supplier);
        bill.put("supplier_ref", ref);
        bill.put("total_minor", Long.parseLong(qty) * 100);
        bill.put("bill_date", "2026-10-08");
        bill.put("due_date", "2026-11-08");
        bill.put("lines", List.of(billLine));
        return keyed(b.api(), "/supplier-bills", bill);
    }

    static JsonNode pay(Biz b, UUID supplier, UUID shop, long amount) {
        Map<String, Object> payment = new LinkedHashMap<>();
        payment.put("supplier_id", supplier);
        payment.put("branch_id", shop);
        payment.put("method", "bank");
        payment.put("amount_minor", amount);
        return keyed(b.api(), "/supplier-payments", payment);
    }

    /** How many rows of a sheet hold {@code value} in a cell. */
    static long rowsWith(XlsxReader.Sheet sheet, String value) {
        return rows(sheet).stream().filter(r -> r.containsValue(value)).count();
    }

    /** The stored run of a file and every audit row of the business's exports and downloads, as one text. */
    static String stored(TestDatabase.Fixture t, JsonNode file) {
        String run = TestDatabase.owner()
                .sql("SELECT row_to_json(r)::text FROM report_runs r WHERE r.id = ?")
                .param(UUID.fromString(file.get("id").asString()))
                .query(String.class)
                .single();
        List<String> audit = TestDatabase.owner()
                .sql("SELECT data::text FROM audit_log WHERE tenant_id = ? AND data IS NOT NULL"
                        + " AND (action LIKE 'core.reports.%' OR action LIKE 'core.documents.%')")
                .param(t.tenantId())
                .query(String.class)
                .list();
        assertThat(audit).isNotEmpty();
        return run + " | " + String.join(" | ", audit);
    }

    @Test
    void supplierInvoicesHoldTheSwitchAndASearchKeptOnlyMaskedAndLeaveVoidedOnesOut() throws Exception {
        Biz b = biz();
        UUID owner = UUID.randomUUID();
        // Alpha: 10 at 100 at the head office, paid in full. Beta: 5 at 100 at the second shop, owing; 3 at 100 at the
        // head office, voided.
        bill(b, b.alpha(), b.t().headOffice(), "10", INVOICE);
        bill(b, b.beta(), b.t().secondBranch(), "5", "TS-INV-42");
        JsonNode wrong = bill(b, b.beta(), b.t().headOffice(), "3", "TS-INV-43");
        keyed(
                b.api(),
                "/supplier-bills/" + wrong.get("id").asString() + "/void",
                Map.of("reason", "Test billed twice"));
        pay(b, b.alpha(), b.t().headOffice(), 1000);

        XlsxReader book = workbook(b.t(), owner, PAYABLE, BILLS, Map.of());
        XlsxReader.Sheet bills = ScreenExportsSlice2IT.sheet(book, "Supplier invoices");
        assertThat(rowsWith(bills, "Paid")).isEqualTo(1);
        assertThat(rowsWith(bills, "Owing")).isEqualTo(1);
        assertThat(rowsWith(bills, "Voided")).isEqualTo(1);
        assertThat(figure(bills, "Total of invoices not voided", "Total (UGX)")).isEqualByComparingTo("1500");
        assertThat(figure(bills, "TS-INV-42", "Still owed (UGX)")).isEqualByComparingTo("500");
        // Review of #1328: the total row says what is still owed as well.
        assertThat(figure(bills, "Total of invoices not voided", "Still owed (UGX)"))
                .isEqualByComparingTo("500");
        assertThat(text(book, false)).contains("Invoiced by supplier and shop", TWO + " (UGX)");

        // The switch on screen: only the invoices still owed, with what they still owe in the total row.
        XlsxReader owing = workbook(b.t(), owner, PAYABLE, BILLS, params("open_only", "true"));
        assertThat(text(owing, false)).contains("TS-INV-42").doesNotContain(INVOICE, "TS-INV-43");
        assertThat(figure(
                        ScreenExportsSlice2IT.sheet(owing, "Supplier invoices"),
                        "Total of invoices not voided",
                        "Still owed (UGX)"))
                .isEqualByComparingTo("500");

        // A search by the supplier's invoice number finds the one invoice; the text is never kept in full.
        JsonNode file = made(b.t(), owner, PAYABLE, BILLS, params("q", INVOICE));
        assertThat(file.toString()).doesNotContain(INVOICE);
        XlsxReader found = workbook(b.t(), owner, PAYABLE, file);
        assertThat(rowsWith(ScreenExportsSlice2IT.sheet(found, "Supplier invoices"), ALPHA))
                .isEqualTo(1);
        assertThat(text(found, false)).doesNotContain(BETA);
        // The invoice row holds its own number; the Parameters sheet holds the search only masked.
        assertThat(ScreenExportsSlice3gIT.text(ScreenExportsSlice2IT.sheet(found, XlsxWriter.ABOUT)))
                .contains("1041")
                .doesNotContain(INVOICE);
        assertThat(stored(b.t(), file)).contains("1041").doesNotContain(INVOICE);

        // A search wider than bms.exports.search-matches (2 here) is refused, with a request to narrow it.
        ResponseEntity<JsonNode> wide = ask(b.t(), owner, PAYABLE, BILLS, params("q", "Test Supplier"));
        assertThat(wide.getStatusCode().value()).isEqualTo(422);
        assertThat(wide.getBody().get("code").asString()).isEqualTo("search_too_wide");
        assertThat(ask(b.t(), owner, PURCHASE, BILLS, Map.of()).getStatusCode().value())
                .isEqualTo(403);
        refusedOnceNarrowed(b.t(), PAYABLE, BILLS, Map.of());

        // Purchasing turned off: refused at the request, and a file made before is refused at download (hidden, 404).
        JsonNode before = made(b.t(), owner, PAYABLE, BILLS, Map.of());
        capability(b.api(), "purchasing", false);
        assertThat(ask(b.t(), owner, PAYABLE, BILLS, Map.of()).getStatusCode().is4xxClientError())
                .isTrue();
        assertThat(downloadUrl(b.t(), owner, PAYABLE, before).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void supplierPaymentsHoldTheStatusAndLeaveReversedOnesOut() throws Exception {
        Biz b = biz();
        UUID owner = UUID.randomUUID();
        bill(b, b.alpha(), b.t().headOffice(), "10", "TS-INV-51");
        bill(b, b.beta(), b.t().secondBranch(), "5", "TS-INV-52");
        pay(b, b.alpha(), b.t().headOffice(), 600);
        JsonNode twice = pay(b, b.beta(), b.t().secondBranch(), 200);
        keyed(
                b.api(),
                "/supplier-payments/" + twice.get("id").asString() + "/reverse",
                Map.of("reason", "Test paid twice"));

        XlsxReader book = workbook(b.t(), owner, PAYABLE, PAYMENTS, Map.of());
        XlsxReader.Sheet payments = ScreenExportsSlice2IT.sheet(book, "Supplier payments");
        assertThat(rowsWith(payments, "Paid")).isEqualTo(1);
        assertThat(rowsWith(payments, "Reversed")).isEqualTo(1);
        assertThat(figure(payments, "Total of payments not reversed", "Amount (UGX)"))
                .isEqualByComparingTo("600");
        assertThat(text(book, false)).contains("Paid by supplier and shop");

        assertThat(data(b.t(), owner, PAYABLE, PAYMENTS, params("status", "reversed")))
                .contains(BETA)
                .doesNotContain(ALPHA);
        assertThat(data(b.t(), owner, PAYABLE, PAYMENTS, params("q", "Alpha")))
                .contains(ALPHA)
                .doesNotContain(BETA);
        // One shop: no shop columns.
        assertThat(data(
                        b.t(),
                        owner,
                        PAYABLE,
                        PAYMENTS,
                        params("branch_id", List.of(b.t().headOffice().toString()))))
                .contains(ALPHA)
                .doesNotContain(BETA, "Paid by supplier and shop");

        assertThat(ask(b.t(), owner, PURCHASE, PAYMENTS, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        refusedOnceNarrowed(b.t(), PAYABLE, PAYMENTS, Map.of());
        // Refused at download once the payables permission is taken.
        JsonNode mine = made(b.t(), owner, PAYABLE, PAYMENTS, Map.of());
        assertThat(downloadUrl(b.t(), owner, PURCHASE, mine).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void suppliersHoldTheirDetailsAndTheBankAccountOnlyForThoseWhoMayEditThem() throws Exception {
        Biz b = biz();
        Map<String, Object> details = new LinkedHashMap<>();
        details.put("email", "orders@supplier-test.example");
        details.put("payment_terms", "30 days");
        details.put("bank_account", "0000111122");
        details.put("supplier_type", "Wholesaler");
        Map<String, Object> gamma = new LinkedHashMap<>();
        gamma.put("name", "Test Supplier Gamma");
        gamma.put("contact", PHONE);
        gamma.put("details", details);
        ok(b.api().post("/suppliers", gamma, PAYER));
        UUID owner = UUID.randomUUID();
        String editor = perms(PURCHASE, PROFIT, "retail.catalogue.manage");

        String all = data(b.t(), owner, editor, SUPPLIERS, Map.of());
        assertThat(all)
                .contains(ALPHA, BETA, "Test Supplier Gamma", "Wholesaler", "30 days", "Bank account", "0000111122")
                .contains("3 suppliers");
        // Without the right to edit suppliers, no bank account, as on screen.
        assertThat(data(b.t(), owner, perms(PURCHASE, PROFIT), SUPPLIERS, Map.of()))
                .contains("Test Supplier Gamma", "Wholesaler")
                .doesNotContain("Bank account", "0000111122");
        // A file with bank accounts is refused at download once the downloader may no longer edit suppliers.
        JsonNode withBank = made(b.t(), owner, editor, SUPPLIERS, Map.of());
        assertThat(downloadUrl(b.t(), owner, perms(PURCHASE, PROFIT), withBank).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);

        // A search by phone: run at the request, kept only masked.
        JsonNode file = made(b.t(), owner, editor, SUPPLIERS, params("q", PHONE));
        assertThat(file.toString()).doesNotContain(PHONE);
        String found = text(workbook(b.t(), owner, editor, file), false);
        assertThat(found).contains("Test Supplier Gamma").doesNotContain(ALPHA, BETA);
        assertThat(stored(b.t(), file)).contains("3456").doesNotContain(PHONE);
        ResponseEntity<JsonNode> wide = ask(b.t(), owner, editor, SUPPLIERS, params("q", "Test Supplier"));
        assertThat(wide.getStatusCode().value()).isEqualTo(422);
        assertThat(wide.getBody().get("code").asString()).isEqualTo("search_too_wide");

        assertThat(ask(b.t(), owner, STOCK_READ, SUPPLIERS, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        refusedOnceNarrowed(b.t(), perms(PURCHASE, PROFIT), SUPPLIERS, Map.of());
    }

    @Test
    void customersHoldWhatEachOwesAndTheTermsOnlyWhileAccountsAreOn() throws Exception {
        TestDatabase.Fixture t = TestDatabase.tenant("sx3e2c", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        UUID item = api.product("SX3E2-02", 600, 1000);
        for (UUID shop : List.of(t.headOffice(), t.secondBranch())) {
            api.stockUp(shop, item, "10");
        }
        capability(api, "customer_accounts", true);
        String admin = RetailTestSupport.ADMIN;
        UUID alpha = RetailTestSupport.id(
                api.post("/customers", Map.of("name", "Test Buyer Alpha", "contact", PHONE), admin));
        UUID beta = RetailTestSupport.id(api.post("/customers", Map.of("name", "Test Buyer Beta"), admin));
        UUID gamma = RetailTestSupport.id(api.post("/customers", Map.of("name", "Test Buyer Gamma"), admin));
        creditSale(api, t.headOffice(), item, alpha);
        creditSale(api, t.secondBranch(), item, alpha);
        creditSale(api, t.secondBranch(), item, beta);

        UUID clerk = UUID.randomUUID();
        XlsxReader book = workbook(t, clerk, SALE_READ, CUSTOMERS, Map.of());
        XlsxReader.Sheet customers = ScreenExportsSlice2IT.sheet(book, "Customers");
        assertThat(figure(customers, "Test Buyer Alpha", "Owed (UGX)")).isEqualByComparingTo("2000");
        assertThat(figure(customers, "Test Buyer Gamma", "Owed (UGX)")).isEqualByComparingTo("0");
        assertThat(figure(customers, "3 customers", "Owed (UGX)")).isEqualByComparingTo("3000");
        assertThat(text(book, false)).contains("Credit limit (UGX)", "Days to pay");

        // A search by phone: run at the request, kept only masked.
        JsonNode file = made(t, clerk, SALE_READ, CUSTOMERS, params("q", PHONE));
        assertThat(file.toString()).doesNotContain(PHONE);
        assertThat(text(workbook(t, clerk, SALE_READ, file), false))
                .contains("Test Buyer Alpha")
                .doesNotContain("Test Buyer Beta", "Test Buyer Gamma");
        assertThat(stored(t, file)).contains("3456").doesNotContain(PHONE);
        ResponseEntity<JsonNode> wide = ask(t, clerk, SALE_READ, CUSTOMERS, params("q", "Test Buyer"));
        assertThat(wide.getStatusCode().value()).isEqualTo(422);
        assertThat(wide.getBody().get("code").asString()).isEqualTo("search_too_wide");

        // Review of #1328: Customer ageing refuses a search wider than bms.exports.search-matches (2 here) too, once a
        // third customer owes.
        creditSale(api, t.headOffice(), item, gamma);
        ResponseEntity<JsonNode> ageing =
                ask(t, clerk, SALE_READ, "retail.export.customer_ageing", params("q", "Test Buyer"));
        assertThat(ageing.getStatusCode().value()).as("%s", ageing.getBody()).isEqualTo(422);
        assertThat(ageing.getBody().get("code").asString()).isEqualTo("search_too_wide");

        // Customer accounts off: no credit limit or terms, as on screen, and a file made with them is refused at
        // download (hidden, 404; review of #1328).
        JsonNode withTerms = made(t, clerk, SALE_READ, CUSTOMERS, Map.of());
        capability(api, "customer_accounts", false);
        assertThat(downloadUrl(t, clerk, SALE_READ, withTerms).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(data(t, clerk, SALE_READ, CUSTOMERS, Map.of()))
                .contains("Test Buyer Alpha")
                .doesNotContain("Credit limit", "Days to pay");

        assertThat(ask(t, clerk, STOCK_READ, CUSTOMERS, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        refusedOnceNarrowed(t, SALE_READ, CUSTOMERS, Map.of());
    }

    static void creditSale(RetailTestSupport api, UUID shop, UUID item, UUID customer) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", shop);
        body.put("payment_method", "credit");
        body.put("customer_id", customer);
        body.put("lines", List.of(Map.of("product_id", item, "qty", "1")));
        ok(api.postKeyed(
                "/sales", body, RetailTestSupport.ADMIN, "*", UUID.randomUUID().toString()));
    }
}
