package com.rincoltech.bms.retail.purchasing;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.TenantContext;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.retail.reports.SalesPace;
import com.rincoltech.bms.testsupport.KeyOwnership;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * The reorder brain (FR-RET-125, issue #1150, ADR-177): an item that runs out before the supplier can deliver is listed under
 * the supplier it was last bought from, with a suggestion in whole cartons; one tap makes a draft order per supplier and shop,
 * once for a repeated key, and the item then drops off the list because it is on order; the order's PDF is the file shared on
 * WhatsApp; a supplier's lead days change what is listed; an item never bought from a supplier is listed apart. The clock is
 * pinned (2026-10-08 in Kampala). Every name and amount is fabricated.
 */
class RetailReorderIT extends LandedCostTestBase {

    @Autowired
    SalesPace salesPace;

    JsonNode reorder() {
        ResponseEntity<JsonNode> r = api.get("/reorder", BUYER);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }

    ResponseEntity<JsonNode> leadDays(Integer days) {
        Map<String, Object> body = new HashMap<>();
        body.put("lead_days", days);
        return api.call(HttpMethod.PUT, "/reorder/suppliers/" + supplier, body, BUYER, "*", Map.of());
    }

    static JsonNode lineOf(JsonNode reorder, UUID productId) {
        for (JsonNode g : reorder.get("suppliers")) {
            for (JsonNode l : g.get("lines")) {
                if (l.get("product_id").asString().equals(productId.toString())) {
                    return l;
                }
            }
        }
        return null;
    }

    @Test
    void anItemThatRunsOutIsListedInWholeCartonsAndOneTapMakesTheDraftOrderOnce() {
        capability("units", true);
        UUID carton = api.unit("carton");
        ResponseEntity<JsonNode> pack =
                api.post("/products/" + product + "/units", Map.of("unit_id", carton, "factor", "10"), ADMIN);
        assertThat(pack.getStatusCode()).as("%s", pack.getBody()).isEqualTo(HttpStatus.CREATED);
        receive(hq, product, "30", 100);
        assertThat(api.sell(hq, "cash", product, "28").getStatusCode()).isEqualTo(HttpStatus.CREATED);

        // 28 sold in both windows: 56 over 84 days, two thirds a day. 2 left last 3 days; lead 7 plus review 7 needs
        // 9.33.
        JsonNode plan = reorder();
        assertThat(plan.get("as_of").asString()).isEqualTo(TODAY);
        assertThat(plan.get("default_lead_days").asInt()).isEqualTo(7);
        JsonNode group = plan.get("suppliers").get(0);
        assertThat(group.get("supplier_id").asString()).isEqualTo(supplier.toString());
        assertThat(group.has("lead_days")).isFalse();
        assertThat(group.get("lead_days_used").asInt()).isEqualTo(7);
        JsonNode line = lineOf(plan, product);
        assertThat(line).isNotNull();
        assertThat(line.get("branch_id").asString()).isEqualTo(hq.toString());
        assertThat(line.get("left").asString()).isEqualTo("2.000");
        assertThat(line.get("on_order").asString()).isEqualTo("0.000");
        assertThat(line.get("sold_per_week").asString()).isEqualTo("4.667");
        assertThat(line.get("days_left").asInt()).isEqualTo(3);
        assertThat(line.get("runs_out_on").asString()).isEqualTo("2026-10-11");
        // 14 needed for 7 plus 14 days, 12 short: 2 cartons of 10 at 10 x 100.
        assertThat(line.get("unit_id").asString()).isEqualTo(carton.toString());
        assertThat(line.get("pack_factor").asString()).isEqualTo("10.000");
        assertThat(line.get("qty").asString()).isEqualTo("2.000");
        assertThat(line.get("base_qty").asString()).isEqualTo("20.000");
        assertThat(line.get("cost_minor").asLong()).isEqualTo(1_000);
        assertThat(line.get("line_total_minor").asLong()).isEqualTo(2_000);
        assertThat(group.get("total_minor").asLong()).isEqualTo(2_000);
        // An item that did not sell is not listed.
        assertThat(lineOf(plan, product2)).isNull();

        Map<String, Object> l = new LinkedHashMap<>();
        l.put("supplier_id", supplier);
        l.put("branch_id", hq);
        l.put("product_id", product);
        l.put("unit_id", carton);
        l.put("qty", "2");
        l.put("cost_minor", 1_000);
        String key = key();
        ResponseEntity<JsonNode> built = api.postKeyed("/reorder/orders", Map.of("lines", List.of(l)), BUYER, "*", key);
        assertThat(built.getStatusCode()).as("%s", built.getBody()).isEqualTo(HttpStatus.CREATED);
        JsonNode orders = built.getBody().get("orders");
        assertThat(orders).hasSize(1);
        JsonNode order = orders.get(0);
        assertThat(order.get("status").asString()).isEqualTo("draft");
        assertThat(order.get("supplier_id").asString()).isEqualTo(supplier.toString());
        assertThat(order.get("branch_id").asString()).isEqualTo(hq.toString());
        assertThat(order.get("expected_on").asString()).isEqualTo("2026-10-15");
        assertThat(order.get("total_minor").asLong()).isEqualTo(2_000);
        assertThat(order.get("note").asString()).isEqualTo("Made from Running out");

        // The same key replays the same order and makes no second one.
        ResponseEntity<JsonNode> again = api.postKeyed("/reorder/orders", Map.of("lines", List.of(l)), BUYER, "*", key);
        assertThat(again.getHeaders().getFirst("Idempotent-Replayed")).isEqualTo("true");
        assertThat(again.getBody().get("orders").get(0).get("id").asString())
                .isEqualTo(order.get("id").asString());
        assertThat(scalar("SELECT count(*) FROM retail_purchase_orders WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);

        // 20 on order and 2 left last long enough: the item is off the list.
        assertThat(lineOf(reorder(), product)).isNull();

        // A draft is not shared: it may still wait for a second person's approval (ADR-033).
        String pdfPath = "/api/v1/retail/purchase-orders/" + order.get("id").asString() + "/pdf";
        // Asked as a file, as the order page asks (the route produces only a PDF, so the refusal is read by its
        // status).
        ResponseEntity<byte[]> draftPdf = http.exchange(
                pdfPath, HttpMethod.GET, new HttpEntity<>(api.headers(BUYER, "*", Map.of())), byte[].class);
        assertThat(draftPdf.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);

        // Once sent, the order's PDF is the file shared on WhatsApp.
        ResponseEntity<JsonNode> sent =
                keyed("/purchase-orders/" + order.get("id").asString() + "/send", Map.of(), BUYER);
        assertThat(sent.getStatusCode()).as("%s", sent.getBody()).isEqualTo(HttpStatus.OK);
        ResponseEntity<byte[]> pdf = http.exchange(
                pdfPath, HttpMethod.GET, new HttpEntity<>(api.headers(BUYER, "*", Map.of())), byte[].class);
        assertThat(pdf.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(pdf.getHeaders().getContentType()).isEqualTo(MediaType.APPLICATION_PDF);
        assertThat(new String(pdf.getBody(), 0, 4, java.nio.charset.StandardCharsets.US_ASCII))
                .isEqualTo("%PDF");
    }

    @Test
    void aSuppliersLeadDaysChangeWhatIsListedAndAnItemWithNoSupplierIsListedApart() {
        receive(hq, product, "20", 100);
        api.sell(hq, "cash", product, "10");
        // 20 over 84 days; 10 left lasts 42 days, past 7 plus 7.
        assertThat(lineOf(reorder(), product)).isNull();

        // A supplier 60 days away: 10 left is short of 67 days. 17.62 needed for 60 plus 14 days, 8 pieces.
        ResponseEntity<JsonNode> set = leadDays(60);
        assertThat(set.getStatusCode()).as("%s", set.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(set.getBody().get("lead_days").asInt()).isEqualTo(60);
        JsonNode plan = reorder();
        JsonNode line = lineOf(plan, product);
        assertThat(line).isNotNull();
        assertThat(line.has("unit_id")).isFalse();
        assertThat(line.get("qty").asString()).isEqualTo("8.000");
        assertThat(plan.get("suppliers").get(0).get("lead_days").asInt()).isEqualTo(60);
        assertThat(scalar(
                        "SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'retail.supplier.lead_days_set'",
                        t.tenantId()))
                .isEqualTo(1);

        // More than 90 days is refused; clearing them goes back to 7.
        assertThat(leadDays(91).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(leadDays(null).getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(lineOf(reorder(), product)).isNull();

        // An item counted in but never bought from a supplier is listed with no supplier, after the suppliers.
        api.stockUp(hq, product2, "5");
        api.sell(hq, "cash", product2, "4");
        JsonNode apart = reorder();
        JsonNode last = apart.get("suppliers").get(apart.get("suppliers").size() - 1);
        assertThat(last.has("supplier_id")).isFalse();
        assertThat(last.get("lines").get(0).get("product_id").asString()).isEqualTo(product2.toString());
    }

    // JUSTIFICATION-A3: the three tests the review asked for (out now, another business's supplier, the order cap).
    @Test
    void anItemOutForTheWholeWindowStaysListedAsOutNowWithOnePack() {
        receive(hq, product, "5", 100);
        assertThat(api.sell(hq, "cash", product, "5").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        // The sale moves to 1 July, 99 days back: nothing sold in the 8 weeks because there was none to sell.
        TestDatabase.owner()
                .sql("DO $$ BEGIN PERFORM set_config('bms.allow_mutation', 'on', true);"
                        + " UPDATE retail_sales SET sale_date = DATE '2026-07-01' WHERE tenant_id = '" + t.tenantId()
                        + "'; END $$")
                .update();

        JsonNode line = lineOf(reorder(), product);
        assertThat(line).as("an item out for the whole window is still listed").isNotNull();
        assertThat(line.get("left").asString()).isEqualTo("0.000");
        assertThat(line.get("days_left").asInt()).isZero();
        assertThat(line.get("sold_per_week").asString()).isEqualTo("0.000");
        assertThat(line.get("qty").asString()).isEqualTo("1.000");
        // An item that never sold is no reorder, out or not.
        assertThat(lineOf(reorder(), product2)).isNull();
    }

    @Test
    void anotherBusinessesSupplierIsNeitherChangedNorOrderedFrom() {
        TestDatabase.Fixture other = TestDatabase.tenant("retail-reorder-other", false, true);
        RetailTestSupport theirs = new RetailTestSupport(http, other);
        UUID theirSupplier = RetailTestSupport.id(theirs.post("/suppliers", Map.of("name", "Test Supplier 02"), BUYER));

        Map<String, Object> body = new HashMap<>();
        body.put("lead_days", 30);
        ResponseEntity<JsonNode> set =
                api.call(HttpMethod.PUT, "/reorder/suppliers/" + theirSupplier, body, BUYER, "*", Map.of());
        assertThat(set.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(api.get("/reorder/suppliers/" + theirSupplier, BUYER).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        String withDays = "SELECT count(*) FROM retail_suppliers WHERE id = ? AND lead_days IS NOT NULL";
        assertThat(scalar(withDays, theirSupplier)).isZero();

        Map<String, Object> l = new LinkedHashMap<>();
        l.put("supplier_id", theirSupplier);
        l.put("branch_id", hq);
        l.put("product_id", product);
        l.put("qty", "2");
        l.put("cost_minor", 100);
        ResponseEntity<JsonNode> built =
                api.postKeyed("/reorder/orders", Map.of("lines", List.of(l)), BUYER, "*", key());
        assertThat(built.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(built.getBody().get("errors").get(0).get("field").asString()).isEqualTo("lines");
        assertThat(built.getBody().get("errors").get(0).get("code").asString()).isEqualTo("unknown_supplier");
        assertThat(scalar("SELECT count(*) FROM retail_purchase_orders WHERE tenant_id = ?", t.tenantId()))
                .isZero();
    }

    // JUSTIFICATION-A3: the review of #1173 round 3 asked that the Delivery days page read the supplier itself.
    @Test
    void theDeliveryDaysPageReadsTheSupplierItselfAndTheSameDaysAgainAuditNothing() {
        assertThat(leadDays(60).getStatusCode()).isEqualTo(HttpStatus.OK);
        // Nothing of this supplier runs out, so the list does not name it; the page still opens with its 60 days.
        assertThat(reorder().get("suppliers")).isEmpty();
        ResponseEntity<JsonNode> read = api.get("/reorder/suppliers/" + supplier, BUYER);
        assertThat(read.getStatusCode()).as("%s", read.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(read.getBody().get("supplier_id").asString()).isEqualTo(supplier.toString());
        assertThat(read.getBody().get("supplier_name").asString()).isEqualTo("Test Supplier 01");
        assertThat(read.getBody().get("active").asBoolean()).isTrue();
        assertThat(read.getBody().get("lead_days").asInt()).isEqualTo(60);
        assertThat(read.getBody().get("lead_days_used").asInt()).isEqualTo(60);

        // The same days again change nothing: no second audit row, the version stays.
        String audits =
                "SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'retail.supplier.lead_days_set'";
        String version = "SELECT version FROM retail_suppliers WHERE id = ?";
        long before = scalar(version, supplier);
        ResponseEntity<JsonNode> same = leadDays(60);
        assertThat(same.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(same.getBody().get("lead_days").asInt()).isEqualTo(60);
        assertThat(scalar(audits, t.tenantId())).isEqualTo(1);
        assertThat(scalar(version, supplier)).isEqualTo(before);

        // Cleared, the page says 7 days are used and shows no days of its own.
        assertThat(leadDays(null).getStatusCode()).isEqualTo(HttpStatus.OK);
        JsonNode cleared = api.get("/reorder/suppliers/" + supplier, BUYER).getBody();
        assertThat(cleared.has("lead_days")).isFalse();
        assertThat(cleared.get("lead_days_used").asInt()).isEqualTo(7);
        assertThat(scalar(audits, t.tenantId())).isEqualTo(2);

        assertThat(api.get("/reorder/suppliers/" + UUID.randomUUID(), BUYER).getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(api.get("/reorder/suppliers/" + supplier, "retail.stock.read")
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
    }

    // JUSTIFICATION-A3: the review of #1173 round 3 asked that an inactive supplier be shown as one and refused.
    @Test
    void anInactiveSuppliersItemsAreListedUnderItAsInactiveAndNothingIsOrderedFromIt() {
        receive(hq, product, "30", 100);
        assertThat(api.sell(hq, "cash", product, "28").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        String orders = "SELECT count(*) FROM retail_purchase_orders WHERE tenant_id = ?";
        long ordersBefore = scalar(orders, t.tenantId());
        long version = scalar("SELECT version FROM retail_suppliers WHERE id = ?", supplier);
        ResponseEntity<JsonNode> off = api.call(
                HttpMethod.PATCH,
                "/suppliers/" + supplier,
                Map.of("active", false),
                ADMIN,
                "*",
                Map.of("If-Match", String.valueOf(version)));
        assertThat(off.getStatusCode()).as("%s", off.getBody()).isEqualTo(HttpStatus.OK);

        // Still under the supplier it was bought from, marked inactive, not under "No supplier yet".
        JsonNode plan = reorder();
        JsonNode group = plan.get("suppliers").get(0);
        assertThat(group.get("supplier_id").asString()).isEqualTo(supplier.toString());
        assertThat(group.get("active").asBoolean()).isFalse();
        assertThat(lineOf(plan, product)).isNotNull();

        Map<String, Object> l = new LinkedHashMap<>();
        l.put("supplier_id", supplier);
        l.put("branch_id", hq);
        l.put("product_id", product);
        l.put("qty", "14");
        l.put("cost_minor", 100);
        ResponseEntity<JsonNode> built =
                api.postKeyed("/reorder/orders", Map.of("lines", List.of(l)), BUYER, "*", key());
        assertThat(built.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        JsonNode error = built.getBody().get("errors").get(0);
        assertThat(error.get("field").asString()).isEqualTo("lines");
        assertThat(error.get("code").asString()).isEqualTo("supplier_inactive");
        assertThat(error.get("message").asString()).startsWith("Test Supplier 01 is no longer in use");
        assertThat(scalar(orders, t.tenantId())).isEqualTo(ordersBefore);

        // Nothing to order from it, so the list carries no suggestion and no cost for it (ADR-177 decision 4).
        JsonNode line = lineOf(plan, product);
        assertThat(line.has("qty")).isFalse();
        assertThat(line.has("base_qty")).isFalse();
        assertThat(line.has("cost_minor")).isFalse();
        assertThat(line.has("line_total_minor")).isFalse();
        assertThat(group.has("total_minor")).isFalse();
        // What is left and how fast it sells still show.
        assertThat(line.get("left").asString()).isEqualTo("2.000");
        assertThat(line.get("days_left").asInt()).isEqualTo(3);
    }

    /** Goods received from a supplier into a branch, as {@code receive} does for the base's own supplier. */
    void receiveFrom(UUID from, UUID branch, UUID prod, String qty, long cost) {
        Map<String, Object> l = new LinkedHashMap<>();
        l.put("product_id", prod);
        l.put("qty", qty);
        l.put("cost_minor", cost);
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("supplier_id", from);
        b.put("branch_id", branch);
        b.put("lines", List.of(l));
        ResponseEntity<JsonNode> r = keyed("/goods-receipts", b, BUYER);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
    }

    static JsonNode groupOf(JsonNode reorder, UUID supplierId) {
        for (JsonNode g : reorder.get("suppliers")) {
            if (g.has("supplier_id") && g.get("supplier_id").asString().equals(supplierId.toString())) {
                return g;
            }
        }
        return null;
    }

    static Map<String, Object> buildLine(UUID supplierId, UUID branchId, UUID productId) {
        Map<String, Object> l = new LinkedHashMap<>();
        l.put("supplier_id", supplierId);
        l.put("branch_id", branchId);
        l.put("product_id", productId);
        l.put("qty", "1");
        l.put("cost_minor", 100);
        return l;
    }

    // JUSTIFICATION-A3: the review of #1173 round 4 asked for these (attribution per shop, the caps, the key per
    // person).
    @Test
    void eachShopsItemGoesUnderTheSupplierThatShopLastBoughtItFrom() {
        // Head office buys from Test Supplier 01; the second shop buys the same item from Test Forwarder 01, later.
        receive(hq, product, "30", 100);
        receiveFrom(forwarder, br2, product, "30", 100);
        assertThat(api.sell(hq, "cash", product, "28").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(api.sell(br2, "cash", product, "28").getStatusCode()).isEqualTo(HttpStatus.CREATED);

        JsonNode plan = reorder();
        JsonNode ours = groupOf(plan, supplier);
        JsonNode theirs = groupOf(plan, forwarder);
        assertThat(ours).as("head office's line under its own supplier").isNotNull();
        assertThat(theirs).as("the second shop's line under its own supplier").isNotNull();
        assertThat(ours.get("lines")).hasSize(1);
        assertThat(ours.get("lines").get(0).get("branch_id").asString()).isEqualTo(hq.toString());
        assertThat(theirs.get("lines")).hasSize(1);
        assertThat(theirs.get("lines").get(0).get("branch_id").asString()).isEqualTo(br2.toString());
    }

    @Test
    void aShopThatNeverBoughtTheItemTakesTheSupplierTheBusinessLastBoughtItFrom() {
        receive(hq, product, "5", 100);
        // Stock reaches the second shop without a purchase there: counted in, so the business's supplier is used.
        api.stockUp(br2, product, "30");
        assertThat(api.sell(br2, "cash", product, "28").getStatusCode()).isEqualTo(HttpStatus.CREATED);

        JsonNode line = groupOf(reorder(), supplier).get("lines").get(0);
        assertThat(line.get("branch_id").asString()).isEqualTo(br2.toString());
    }

    @Test
    void aSupplierAndShopPastTwoHundredLinesIsSplitIntoOrdersThatEachCanStillBeEdited() {
        List<Map<String, Object>> lines = new ArrayList<>();
        for (int i = 0; i < 201; i++) {
            lines.add(buildLine(supplier, hq, i % 2 == 0 ? product : product2));
        }
        // One more supplier and shop than one order holds was refused before (422 on the 200 lines of one order).
        ResponseEntity<JsonNode> built = api.postKeyed("/reorder/orders", Map.of("lines", lines), BUYER, "*", key());
        assertThat(built.getStatusCode()).as("%s", built.getBody()).isEqualTo(HttpStatus.CREATED);
        JsonNode orders = built.getBody().get("orders");
        assertThat(orders).hasSize(2);
        assertThat(orders.get(0).get("lines")).hasSize(200);
        assertThat(orders.get(1).get("lines")).hasSize(1);
        for (JsonNode o : orders) {
            assertThat(o.get("status").asString()).isEqualTo("draft");
            assertThat(o.get("supplier_id").asString()).isEqualTo(supplier.toString());
        }
    }

    @Test
    void anotherPersonsKeyOnMakeOrdersIsRefusedAndGetsNoneOfTheOrders() {
        Map<String, Object> body = Map.of("lines", List.of(buildLine(supplier, hq, product)));
        String key = key();
        ResponseEntity<JsonNode> made = api.postKeyed("/reorder/orders", body, BUYER, "*", key);
        assertThat(made.getStatusCode()).as("%s", made.getBody()).isEqualTo(HttpStatus.CREATED);

        RetailTestSupport someoneElse = new RetailTestSupport(http, t);
        ResponseEntity<JsonNode> asThem = someoneElse.postKeyed("/reorder/orders", body, BUYER, "*", key);
        KeyOwnership.refused(asThem, made, body);
        assertThat(asThem.getBody().has("orders")).isFalse();
        assertThat(scalar("SELECT count(*) FROM retail_purchase_orders WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);

        KeyOwnership.replayed(api.postKeyed("/reorder/orders", body, BUYER, "*", key), made);
        assertThat(scalar("SELECT count(*) FROM retail_purchase_orders WHERE tenant_id = ?", t.tenantId()))
                .isEqualTo(1);
    }

    @Test
    void theDeliveryDaysListShowsEverySupplierInUseByNameWithTheirDays() {
        assertThat(leadDays(10).getStatusCode()).isEqualTo(HttpStatus.OK);
        UUID gone = RetailTestSupport.id(api.post("/suppliers", Map.of("name", "Test Supplier 03"), BUYER));
        long version = scalar("SELECT version FROM retail_suppliers WHERE id = ?", gone);
        assertThat(api.call(
                                HttpMethod.PATCH,
                                "/suppliers/" + gone,
                                Map.of("active", false),
                                ADMIN,
                                "*",
                                Map.of("If-Match", String.valueOf(version)))
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        TestDatabase.Fixture other = TestDatabase.tenant("retail-reorder-list-other", false, true);
        new RetailTestSupport(http, other).post("/suppliers", Map.of("name", "Test Supplier 04"), BUYER);

        ResponseEntity<JsonNode> r = api.get("/reorder/suppliers", BUYER);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode list = r.getBody().get("suppliers");
        // By name; neither the one no longer in use nor another business's.
        assertThat(list).hasSize(2);
        assertThat(list.get(0).get("supplier_name").asString()).isEqualTo("Test Forwarder 01");
        assertThat(list.get(0).has("lead_days")).isFalse();
        assertThat(list.get(0).get("lead_days_used").asInt()).isEqualTo(7);
        assertThat(list.get(1).get("supplier_id").asString()).isEqualTo(supplier.toString());
        assertThat(list.get(1).get("lead_days").asInt()).isEqualTo(10);
        assertThat(r.getBody().get("truncated").asBoolean()).isFalse();

        assertThat(api.get("/reorder/suppliers", "retail.stock.read").getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void oneTapMakesAtMostTwentyOrders() {
        List<Map<String, Object>> lines = new ArrayList<>();
        for (int i = 0; i < 21; i++) {
            Map<String, Object> l = new LinkedHashMap<>();
            l.put("supplier_id", UUID.randomUUID());
            l.put("branch_id", hq);
            l.put("product_id", product);
            l.put("qty", "1");
            l.put("cost_minor", 100);
            lines.add(l);
        }
        ResponseEntity<JsonNode> built = api.postKeyed("/reorder/orders", Map.of("lines", lines), BUYER, "*", key());
        assertThat(built.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(built.getBody().get("errors").get(0).get("code").asString()).isEqualTo("too_many_orders");
        // The way out is one the page offers: each supplier's own Make this order.
        assertThat(built.getBody().get("errors").get(0).get("message").asString())
                .contains("Make this order on its card");
        assertThat(scalar("SELECT count(*) FROM retail_purchase_orders WHERE tenant_id = ?", t.tenantId()))
                .isZero();
    }

    // JUSTIFICATION-A3: the review asked for a test that the pace with no days limit does not fail.
    @Test
    void thePaceWithNoDaysLimitListsEveryItemThatSoldAndTheLimitStillFilters() {
        receive(hq, product, "30", 100);
        assertThat(api.sell(hq, "cash", product, "28").getStatusCode()).isEqualTo(HttpStatus.CREATED);
        LocalDate today = LocalDate.parse(TODAY);

        // No limit, as the reorder brain asks: the filter is left out and nothing fails. 2 left at 28 in 56 days.
        List<SalesPace.ItemPace> all =
                TenantContext.callAs(t.tenantId(), () -> salesPace.pace(null, today, 56, null, 10));
        assertThat(all).extracting(SalesPace.ItemPace::productId).containsExactly(product);
        SalesPace.ItemPace p = all.get(0);
        assertThat(p.qty()).isEqualByComparingTo("2");
        assertThat(p.sold()).isEqualByComparingTo("28");
        assertThat(SalesPace.daysLeft(p.qty(), p.sold(), 56)).isEqualTo(4);

        // With a limit, as the evening report asks: 4 days left is under 5 and not under 4.
        assertThat(TenantContext.callAs(t.tenantId(), () -> salesPace.pace(null, today, 56, 5, 10)))
                .hasSize(1);
        assertThat(TenantContext.callAs(t.tenantId(), () -> salesPace.pace(null, today, 56, 4, 10)))
                .isEmpty();
    }

    @Test
    void theListNeedsPurchasingAndThePermissionToOrder() {
        assertThat(api.get("/reorder", "retail.stock.read").getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        capability("purchasing", false);
        ResponseEntity<JsonNode> off = api.get("/reorder", BUYER);
        assertThat(off.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(code(off)).isEqualTo("capability_not_enabled");
    }
}
