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
 * The Exports of Restocks, Goods received and Purchase orders (issue #1321, slice 3g of #1243, ADR-196 addendum): the days,
 * status and search on screen, a search run once at the request and kept only masked, the Total rows that leave voided and
 * cancelled records out, the shops as columns, a person without profit read who gets only their own records (ADR-055), and
 * refusal at download once the shops are narrowed. Every business, supplier, number and figure is fabricated; the business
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
class ScreenExportsSlice3gIT extends ScreenExportsItSupport {

    static final String PURCHASE = "retail.purchase.create";
    static final String PROFIT = "retail.profit.read";
    static final String STOCK_READ = "retail.stock.read";
    static final String SETTINGS = "core.settings.manage";
    static final String BUYER = RetailTestSupport.ADMIN + ",retail.purchase.approve";
    static final String TWO = "Test Branch Two";
    static final String RESTOCKS = "retail.export.restocks";
    static final String RECEIVED = "retail.export.goods_received";
    static final String ORDERS = "retail.export.purchase_orders";
    static final String SUPPLIER_ONE = "Test Supplier Alpha";
    static final String SUPPLIER_TWO = "Test Supplier Beta";
    /** A fabricated delivery note number: eight letters and digits, so a search for it is stored masked. */
    static final String NOTE = "DN20261008";

    record Biz(TestDatabase.Fixture t, RetailTestSupport api, UUID item, UUID one, UUID two) {}

    /**
     * Purchasing on, two suppliers and two items: SX3G-01 at 600, SX3G-02 at 100. Restocks, receipts and orders are made by
     * each test as it needs them.
     */
    Biz biz() {
        TestDatabase.Fixture t = TestDatabase.tenant("sx3g", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        String etag = api.get("/settings/capabilities", SETTINGS).getHeaders().getETag();
        ok(api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("purchasing", true),
                SETTINGS,
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag)));
        UUID item = api.product("SX3G-01", 600, 1000);
        api.product("SX3G-02", 100, 200);
        UUID one = RetailTestSupport.id(api.post("/suppliers", Map.of("name", SUPPLIER_ONE), BUYER));
        UUID two = RetailTestSupport.id(api.post("/suppliers", Map.of("name", SUPPLIER_TWO), BUYER));
        return new Biz(t, api, item, one, two);
    }

    static void ok(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode().is2xxSuccessful()).as("%s", r.getBody()).isTrue();
    }

    static JsonNode keyed(RetailTestSupport api, String path, Object body, String perms) {
        ResponseEntity<JsonNode> r =
                api.postKeyed(path, body, perms, "*", UUID.randomUUID().toString());
        ok(r);
        return r.getBody();
    }

    UUID code(Biz b, String code) {
        return TestDatabase.owner()
                .sql("SELECT id FROM retail_products WHERE tenant_id = ? AND code = ?")
                .param(b.t().tenantId())
                .param(code)
                .query(UUID.class)
                .single();
    }

    /** A cash restock of one item at its buying price, into each shop given with its quantity. */
    static JsonNode restock(RetailTestSupport api, UUID item, long cost, Map<UUID, String> qtyByShop) {
        List<Map<String, Object>> split = qtyByShop.entrySet().stream()
                .map(e -> Map.<String, Object>of("branch_id", e.getKey(), "qty", e.getValue()))
                .toList();
        return keyed(
                api,
                "/purchases",
                Map.of(
                        "purchased_on",
                        "2026-10-08",
                        "payment_method",
                        "cash",
                        "lines",
                        List.of(Map.of("product_id", item, "cost_minor", cost, "qty_by_branch", split))),
                RetailTestSupport.ADMIN);
    }

    static JsonNode order(Biz b, UUID supplier, UUID shop, String qty, long cost) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("supplier_id", supplier);
        body.put("branch_id", shop);
        body.put("lines", List.of(Map.of("product_id", b.item(), "qty", qty, "cost_minor", cost)));
        return keyed(b.api(), "/purchase-orders", body, BUYER);
    }

    static JsonNode receipt(Biz b, UUID supplier, UUID shop, String deliveryRef, String qty, long cost) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("supplier_id", supplier);
        body.put("branch_id", shop);
        if (deliveryRef != null) {
            body.put("delivery_ref", deliveryRef);
        }
        body.put("lines", List.of(Map.of("product_id", b.item(), "qty", qty, "cost_minor", cost)));
        return keyed(b.api(), "/goods-receipts", body, BUYER);
    }

    /** How many rows of a sheet hold {@code value} in a cell. */
    static long rowsWith(XlsxReader.Sheet sheet, String value) {
        return rows(sheet).stream().filter(r -> r.containsValue(value)).count();
    }

    @Test
    void restocksHoldTheDaysAndStatusOnScreenTheirLinesAndTheShopsAsColumns() throws Exception {
        Biz b = biz();
        String full = perms(PURCHASE, PROFIT);
        UUID owner = UUID.randomUUID();
        UUID lamp = code(b, "SX3G-02");
        // Two at the head office and one at the second shop at 600: 1,800. Four lamps at 100, voided.
        restock(b.api(), b.item(), 600, Map.of(b.t().headOffice(), "2", b.t().secondBranch(), "1"));
        JsonNode mistake = restock(b.api(), lamp, 100, Map.of(b.t().headOffice(), "4"));
        keyed(
                b.api(),
                "/purchases/" + mistake.get("id").asString() + "/void",
                Map.of("reason", "Test entered twice"),
                RetailTestSupport.ADMIN);

        XlsxReader book = workbook(b.t(), owner, full, RESTOCKS, params("from", "2026-10-01", "to", "2026-10-08"));
        XlsxReader.Sheet restocks = ScreenExportsSlice2IT.sheet(book, "Past purchases");
        assertThat(rowsWith(restocks, "Recorded")).isEqualTo(1);
        assertThat(rowsWith(restocks, "Voided")).isEqualTo(1);
        // The voided restock is listed and left out of the total.
        assertThat(figure(restocks, "Total of purchases not voided", "Total (UGX)"))
                .isEqualByComparingTo("1800");
        // One line per shop of each restock line.
        XlsxReader.Sheet lines = ScreenExportsSlice2IT.sheet(book, "Purchase lines");
        assertThat(rowsWith(lines, "SX3G-01")).isEqualTo(2);
        assertThat(rowsWith(lines, "SX3G-02")).isEqualTo(1);
        // More than one shop: each shop its own column.
        assertThat(text(book, false)).contains("Bought by item and shop", TWO);

        // The status on screen.
        String voided = data(b.t(), owner, full, RESTOCKS, params("status", "voided"));
        assertThat(voided).contains("SX3G-02").doesNotContain("SX3G-01");
        // Days with nothing bought, and days the wrong way round.
        assertThat(data(b.t(), owner, full, RESTOCKS, params("from", "2026-10-01", "to", "2026-10-07")))
                .doesNotContain("SX3G-01", "SX3G-02");
        assertThat(ask(b.t(), owner, full, RESTOCKS, params("from", "2026-10-08", "to", "2026-10-01"))
                        .getStatusCode()
                        .value())
                .isEqualTo(422);

        // Not their screen without the restock permission.
        assertThat(ask(b.t(), owner, STOCK_READ, RESTOCKS, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        refusedOnceNarrowed(b.t(), full, RESTOCKS, Map.of());
    }

    @Test
    void withoutProfitReadAPersonGetsOnlyTheirOwnRestocks() throws Exception {
        Biz b = biz();
        restock(b.api(), b.item(), 600, Map.of(b.t().headOffice(), "1"));
        // Another person records a restock of the lamp.
        RetailTestSupport theirs = new RetailTestSupport(http, b.t());
        restock(theirs, code(b, "SX3G-02"), 100, Map.of(b.t().headOffice(), "3"));

        String seller = perms(PURCHASE);
        String mine = data(b.t(), theirs.userId(), seller, RESTOCKS, Map.of());
        assertThat(mine).contains("SX3G-02").doesNotContain("SX3G-01");
        assertThat(data(b.t(), UUID.randomUUID(), perms(PURCHASE, PROFIT), RESTOCKS, Map.of()))
                .contains("SX3G-01", "SX3G-02");

        // A file of everyone's restocks is refused to a downloader who now sees only their own.
        UUID manager = UUID.randomUUID();
        JsonNode every = made(b.t(), manager, perms(PURCHASE, PROFIT), RESTOCKS, Map.of());
        assertThat(downloadUrl(b.t(), manager, seller, every).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        // The same for goods received and purchase orders.
        JsonNode deliveries = made(b.t(), manager, perms(PURCHASE, PROFIT), RECEIVED, Map.of());
        assertThat(downloadUrl(b.t(), manager, seller, deliveries).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        JsonNode orders = made(b.t(), manager, perms(PURCHASE, PROFIT), ORDERS, Map.of());
        assertThat(downloadUrl(b.t(), manager, seller, orders).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void goodsReceivedHoldTheStatusAndASearchKeptOnlyMasked() throws Exception {
        Biz b = biz();
        String full = perms(PURCHASE, PROFIT);
        UUID owner = UUID.randomUUID();
        // 5 at 100 from the first supplier at the head office, with a delivery note; 3 at 100 from the second at the
        // second
        // shop; 1 at 100 from the second at the head office.
        receipt(b, b.one(), b.t().headOffice(), NOTE, "5", 100);
        receipt(b, b.two(), b.t().secondBranch(), null, "3", 100);
        receipt(b, b.two(), b.t().headOffice(), null, "1", 100);

        XlsxReader book = workbook(b.t(), owner, full, RECEIVED, Map.of());
        XlsxReader.Sheet received = ScreenExportsSlice2IT.sheet(book, "Goods received");
        assertThat(rowsWith(received, "Received")).isEqualTo(3);
        assertThat(figure(received, "Total of deliveries not voided", "Total (UGX)"))
                .isEqualByComparingTo("900");
        assertThat(text(book, false)).contains("Received by supplier and shop", TWO + " (UGX)");
        assertThat(data(b.t(), owner, full, RECEIVED, params("status", "voided")))
                .doesNotContain(SUPPLIER_ONE, SUPPLIER_TWO);

        // A search by delivery note finds the one delivery; the run keeps the number masked, never in full.
        JsonNode file = made(b.t(), owner, full, RECEIVED, params("q", NOTE));
        assertThat(file.toString()).doesNotContain(NOTE);
        XlsxReader found = workbook(b.t(), owner, full, file);
        assertThat(rowsWith(ScreenExportsSlice2IT.sheet(found, "Goods received"), SUPPLIER_ONE))
                .isEqualTo(1);
        assertThat(text(found, false)).doesNotContain(SUPPLIER_TWO);
        assertThat(text(ScreenExportsSlice2IT.sheet(found, XlsxWriter.ABOUT))).doesNotContain(NOTE);
        String run = TestDatabase.owner()
                .sql("SELECT row_to_json(r)::text FROM report_runs r WHERE r.id = ?")
                .param(UUID.fromString(file.get("id").asString()))
                .query(String.class)
                .single();
        assertThat(run).contains("1008").doesNotContain(NOTE);
        // Nor do the audit rows of the export and its download (review of #1323).
        List<String> audit = TestDatabase.owner()
                .sql("SELECT data::text FROM audit_log WHERE tenant_id = ? AND data IS NOT NULL"
                        + " AND (action LIKE 'core.reports.%' OR action LIKE 'core.documents.%')")
                .param(b.t().tenantId())
                .query(String.class)
                .list();
        assertThat(audit).isNotEmpty().noneMatch(a -> a.contains(NOTE));

        // A search wider than bms.exports.search-matches (2 here) is refused, with a request to narrow it.
        ResponseEntity<JsonNode> wide = ask(b.t(), owner, full, RECEIVED, params("q", "Test Supplier"));
        assertThat(wide.getStatusCode().value()).isEqualTo(422);
        assertThat(wide.getBody().get("code").asString()).isEqualTo("search_too_wide");
        refusedOnceNarrowed(b.t(), full, RECEIVED, Map.of());
    }

    /** Issue #1835: an order that waits for a second person is a state of its own in the file, as on the screen. */
    @Test
    void anOrderThatWaitsForApprovalIsNoDraftInTheFile() throws Exception {
        Biz b = biz();
        String full = perms(PURCHASE, PROFIT);
        UUID owner = UUID.randomUUID();
        TestDatabase.owner()
                .sql("UPDATE tenant_settings SET settings = settings || CAST(? AS jsonb) WHERE tenant_id = ?")
                .params("{\"approval_thresholds_minor\": {\"retail_purchase_order\": 1000}}", b.t().tenantId())
                .update();
        order(b, b.two(), b.t().headOffice(), "1", 100);
        JsonNode large = order(b, b.one(), b.t().headOffice(), "20", 100);
        ResponseEntity<JsonNode> sent = b.api()
                .postKeyed(
                        "/purchase-orders/" + large.get("id").asString() + "/send",
                        Map.of(),
                        BUYER,
                        "*",
                        UUID.randomUUID().toString());
        assertThat(sent.getStatusCode().value()).as("%s", sent.getBody()).isEqualTo(202);

        XlsxReader.Sheet all =
                ScreenExportsSlice2IT.sheet(workbook(b.t(), owner, full, ORDERS, Map.of()), "Purchase orders");
        assertThat(rowsWith(all, "Waits for approval")).isEqualTo(1);
        assertThat(rowsWith(all, "Draft")).isEqualTo(1);
        assertThat(data(b.t(), owner, full, ORDERS, params("status", "waits_for_approval")))
                .contains(SUPPLIER_ONE)
                .doesNotContain(SUPPLIER_TWO);
        assertThat(data(b.t(), owner, full, ORDERS, params("status", "draft")))
                .contains(SUPPLIER_TWO)
                .doesNotContain(SUPPLIER_ONE);
    }

    @Test
    void purchaseOrdersHoldASearchFrozenAtTheRequestAndLeaveCancelledOrdersOutOfTheTotal() throws Exception {
        Biz b = biz();
        String full = perms(PURCHASE, PROFIT);
        UUID owner = UUID.randomUUID();
        // 2 at 100 from the first supplier at the head office: 200. 1 at 250 from the second at the second shop: 250.
        // 3 at 100 from the second at the head office, cancelled.
        order(b, b.one(), b.t().headOffice(), "2", 100);
        order(b, b.two(), b.t().secondBranch(), "1", 250);
        JsonNode cancelled = order(b, b.two(), b.t().headOffice(), "3", 100);
        keyed(
                b.api(),
                "/purchase-orders/" + cancelled.get("id").asString() + "/cancel",
                Map.of("reason", "Test ordered twice"),
                BUYER);

        XlsxReader book = workbook(b.t(), owner, full, ORDERS, Map.of());
        XlsxReader.Sheet orders = ScreenExportsSlice2IT.sheet(book, "Purchase orders");
        assertThat(rowsWith(orders, "Cancelled")).isEqualTo(1);
        assertThat(figure(orders, "Total of orders not cancelled", "Total (UGX)"))
                .isEqualByComparingTo("450");
        assertThat(text(book, false)).contains("Ordered by supplier and shop", TWO + " (UGX)");
        assertThat(data(b.t(), owner, full, ORDERS, params("status", "cancelled")))
                .contains(SUPPLIER_TWO)
                .doesNotContain(SUPPLIER_ONE);

        // The search is run once at the request: an order for the same supplier made before the file runs is not in it.
        ResponseEntity<JsonNode> posted = ask(b.t(), owner, full, ORDERS, params("q", "Alpha"));
        assertThat(posted.getStatusCode().value()).as("%s", posted.getBody()).isEqualTo(202);
        order(b, b.one(), b.t().headOffice(), "7", 100);
        drain();
        JsonNode file = call(
                        HttpMethod.GET,
                        "/api/v1/exports/" + posted.getBody().get("id").asString(),
                        b.t(),
                        owner,
                        full)
                .getBody();
        assertThat(file.get("status").asString()).as("%s", file).isEqualTo("ready");
        XlsxReader.Sheet found = ScreenExportsSlice2IT.sheet(workbook(b.t(), owner, full, file), "Purchase orders");
        assertThat(rowsWith(found, SUPPLIER_ONE)).isEqualTo(1);
        assertThat(figure(found, "Total of orders not cancelled", "Total (UGX)"))
                .isEqualByComparingTo("200");

        // A search wider than bms.exports.search-matches (2 here) is refused.
        ResponseEntity<JsonNode> wide = ask(b.t(), owner, full, ORDERS, params("q", "Test Supplier"));
        assertThat(wide.getStatusCode().value()).isEqualTo(422);
        assertThat(wide.getBody().get("code").asString()).isEqualTo("search_too_wide");
        assertThat(ask(b.t(), owner, STOCK_READ, ORDERS, Map.of())
                        .getStatusCode()
                        .value())
                .isEqualTo(403);
        refusedOnceNarrowed(b.t(), full, ORDERS, Map.of());

        // Refused at download (hidden, 404) once the restock permission is taken, and once purchasing is turned off
        // (review of #1323).
        JsonNode mine = made(b.t(), owner, full, ORDERS, Map.of());
        assertThat(downloadUrl(b.t(), owner, PROFIT, mine).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        JsonNode delivered = made(b.t(), owner, full, RECEIVED, Map.of());
        String etag =
                b.api().get("/settings/capabilities", SETTINGS).getHeaders().getETag();
        ok(b.api()
                .call(
                        HttpMethod.PUT,
                        "/settings/capabilities",
                        Map.of("purchasing", false),
                        SETTINGS,
                        "*",
                        etag == null ? Map.of() : Map.of("If-Match", etag)));
        assertThat(downloadUrl(b.t(), owner, full, mine).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(downloadUrl(b.t(), owner, full, delivered).getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    /** A sheet's cells as one text. */
    static String text(XlsxReader.Sheet sheet) {
        return String.join(
                " | ",
                sheet.rows().stream()
                        .flatMap(r -> r.values().stream())
                        .map(c -> String.valueOf(c.value()))
                        .toList());
    }
}
