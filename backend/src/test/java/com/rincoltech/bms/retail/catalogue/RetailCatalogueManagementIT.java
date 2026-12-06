package com.rincoltech.bms.retail.catalogue;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static com.rincoltech.bms.retail.RetailTestSupport.SALES;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Catalogue management without an operator (#146): rename and deactivate categories and units, edit
 * suppliers and credit buyers, per endpoint and permission, audited without cost. Fabricated data.
 */
class RetailCatalogueManagementIT extends IntegrationTest {

    /** A user who may read stock and add restocks but not manage the catalogue. */
    static final String READER = "retail.stock.read,retail.purchase.create";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-mgmt", false, true);
        api = new RetailTestSupport(http, t);
    }

    /** A PATCH that sends the row's current version, as the screens do. */
    ResponseEntity<JsonNode> patch(String path, Object body, String permissions) {
        String table = path.startsWith("/categories/")
                ? "retail_categories"
                : path.startsWith("/units/")
                        ? "retail_units"
                        : path.startsWith("/suppliers/") ? "retail_suppliers" : "retail_customers";
        UUID id = UUID.fromString(path.substring(path.lastIndexOf('/') + 1));
        int version = TestDatabase.owner()
                .sql("SELECT version FROM " + table + " WHERE id = ?")
                .param(id)
                .query(Integer.class)
                .optional()
                .orElse(1);
        return patchIfMatch(path, body, permissions, String.valueOf(version));
    }

    ResponseEntity<JsonNode> patchIfMatch(String path, Object body, String permissions, String ifMatch) {
        return api.call(
                HttpMethod.PATCH,
                path,
                body,
                permissions,
                "*",
                ifMatch == null ? Map.of() : Map.of("If-Match", ifMatch));
    }

    List<String> actions() {
        return TestDatabase.owner()
                .sql("SELECT action FROM audit_log WHERE tenant_id = ? ORDER BY created_at, action")
                .param(t.tenantId())
                .query(String.class)
                .list();
    }

    // JUSTIFICATION-A3: the review of #715 asks for this switch-off of a stored duplicate to be proven by an IT.
    /**
     * Review of #715 (issue #698): a pair stored before names compared spaces inside ("Test Cables" and "test  cables") can
     * still have one switched off, which is the only way to retire it; only a new name is checked.
     */
    @Test
    void aDuplicateStoredBeforeCanStillBeSwitchedOff() {
        UUID kept = api.category("Test Cables");
        UUID spaced = UUID.randomUUID();
        TestDatabase.owner()
                .sql(
                        "INSERT INTO retail_categories (id, tenant_id, name, code_prefix) VALUES (?, ?, 'test  cables', 'TCX')")
                .params(spaced, t.tenantId())
                .update();
        ResponseEntity<JsonNode> off = patch("/categories/" + spaced, Map.of("active", false), ADMIN);
        assertThat(off.getStatusCode()).as("%s", off.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(off.getBody().get("active").asBoolean()).isFalse();
        ResponseEntity<JsonNode> recoded = patch("/categories/" + spaced, Map.of("code_prefix", "TCY"), ADMIN);
        assertThat(recoded.getStatusCode()).as("%s", recoded.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(recoded.getBody().get("code_prefix").asString()).isEqualTo("TCY");
        // Renaming it to the other spelling is still a duplicate.
        ResponseEntity<JsonNode> renamed = patch("/categories/" + spaced, Map.of("name", "TEST CABLES"), ADMIN);
        assertThat(renamed.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(renamed.getBody().get("existing_id").asString()).isEqualTo(kept.toString());
    }

    @Test
    void aCategoryIsRenamedAndDeactivatedNeverDeleted() {
        UUID product = api.product("MGT-1", 1_000, 1_500);
        JsonNode list = api.get("/categories", ADMIN).getBody().get("items");
        UUID category = UUID.fromString(list.get(0).get("id").asString());
        assertThat(list.get(0).get("product_count").asInt()).isEqualTo(1);
        assertThat(list.get(0).get("active").asBoolean()).isTrue();

        assertThat(patch("/categories/" + category, Map.of("name", "Test Renamed"), SALES)
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<JsonNode> renamed = patch("/categories/" + category, Map.of("name", " Test Renamed "), ADMIN);
        assertThat(renamed.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(renamed.getBody().get("name").asString()).isEqualTo("Test Renamed");
        assertThat(api.get("/products/" + product, ADMIN)
                        .getBody()
                        .get("category")
                        .asString())
                .isEqualTo("Test Renamed");

        UUID other = api.category("Test Other");
        ResponseEntity<JsonNode> clash = patch("/categories/" + other, Map.of("name", "test renamed"), ADMIN);
        assertThat(clash.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(clash.getBody().get("code").asString()).isEqualTo("duplicate_category");

        ResponseEntity<JsonNode> off = patch("/categories/" + category, Map.of("active", false), ADMIN);
        assertThat(off.getBody().get("active").asBoolean()).isFalse();
        assertThat(off.getBody().get("product_count").asInt()).isEqualTo(1);
        // The product keeps its category; a new product cannot choose the switched-off one.
        assertThat(api.get("/products/" + product, ADMIN)
                        .getBody()
                        .get("category_id")
                        .asString())
                .isEqualTo(category.toString());
        UUID unit = api.unit("pcs");
        ResponseEntity<JsonNode> created = api.post(
                "/products",
                Map.of(
                        "code",
                        "MGT-2",
                        "description",
                        "Test item",
                        "category_id",
                        category,
                        "unit_id",
                        unit,
                        "cost_minor",
                        1,
                        "sell_minor",
                        2),
                ADMIN);
        assertThat(created.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(patch("/categories/" + UUID.randomUUID(), Map.of("active", false), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(actions()).contains("retail.category.updated");
    }

    @Test
    void aUnitIsRenamedAndDeactivated() {
        api.product("MGT-3", 1_000, 1_500);
        JsonNode list = api.get("/units", ADMIN).getBody().get("items");
        UUID unit = UUID.fromString(list.get(0).get("id").asString());
        assertThat(list.get(0).get("product_count").asInt()).isEqualTo(1);

        assertThat(patch("/units/" + unit, Map.of("name", "box"), READER).getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(patch("/units/" + unit, Map.of("name", "box"), ADMIN)
                        .getBody()
                        .get("name")
                        .asString())
                .isEqualTo("box");
        UUID pcs = api.unit("pcs");
        assertThat(patch("/units/" + pcs, Map.of("name", "BOX"), ADMIN).getStatusCode())
                .isEqualTo(HttpStatus.CONFLICT);
        assertThat(patch("/units/" + unit, Map.of("active", false), ADMIN)
                        .getBody()
                        .get("active")
                        .asBoolean())
                .isFalse();
        assertThat(patch("/units/" + unit, Map.of("name", " "), ADMIN).getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(actions()).contains("retail.unit.updated");
    }

    /** Issue #625, ADR-100: a unit can be a pack with a usual size in another unit and a use, set on create or later. */
    @Test
    void aUnitKeepsItsUsualPackSizeAndUse() {
        UUID metre = api.unit("test-metre");
        ResponseEntity<JsonNode> roll = api.post(
                "/units",
                Map.of(
                        "name",
                        "test-roll",
                        "usual_pack",
                        Map.of("size", "100", "of_unit_id", metre, "purpose", "both")),
                ADMIN);
        assertThat(roll.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        JsonNode pack = roll.getBody().get("usual_pack");
        assertThat(pack.get("size").asString()).isEqualTo("100.000");
        assertThat(pack.get("of_unit").asString()).isEqualTo("test-metre");
        assertThat(pack.get("purpose").asString()).isEqualTo("both");
        assertThat(roll.getBody().has("price")).isFalse();

        // A plain unit has none; setting one later is an update, and the list shows it.
        UUID box = api.unit("test-box");
        UUID piece = api.unit("test-piece");
        assertThat(patch(
                                "/units/" + box,
                                Map.of("usual_pack", Map.of("size", "50", "of_unit_id", piece, "purpose", "buy")),
                                ADMIN)
                        .getBody()
                        .get("usual_pack")
                        .get("size")
                        .asString())
                .isEqualTo("50.000");
        JsonNode listed = null;
        for (JsonNode u : api.get("/units", ADMIN).getBody().get("items")) {
            if (u.get("id").asString().equals(box.toString())) {
                listed = u;
            }
            if (u.get("id").asString().equals(piece.toString())) {
                assertThat(u.has("usual_pack")).isFalse();
            }
        }
        assertThat(listed.get("usual_pack").get("purpose").asString()).isEqualTo("buy");

        // A pack of itself, of a unit it does not have, a size under one or an unknown use is refused.
        Map<String, Object> self = Map.of("usual_pack", Map.of("size", "2", "of_unit_id", box, "purpose", "both"));
        assertThat(patch("/units/" + box, self, ADMIN).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        Map<String, Object> unknown = Map.of(
                "name",
                "test-bale",
                "usual_pack",
                Map.of("size", "2", "of_unit_id", UUID.randomUUID(), "purpose", "both"));
        assertThat(api.post("/units", unknown, ADMIN).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        Map<String, Object> small = Map.of(
                "name", "test-bale", "usual_pack", Map.of("size", "0.5", "of_unit_id", piece, "purpose", "both"));
        assertThat(api.post("/units", small, ADMIN).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        Map<String, Object> use = Map.of(
                "name", "test-bale", "usual_pack", Map.of("size", "2", "of_unit_id", piece, "purpose", "renting"));
        assertThat(api.post("/units", use, ADMIN).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(api.post(
                                "/units",
                                Map.of(
                                        "name",
                                        "test-bale",
                                        "usual_pack",
                                        Map.of("size", "2", "of_unit_id", piece, "purpose", "both")),
                                READER)
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(actions()).contains("retail.unit.created", "retail.unit.updated");
        // The audit names the smaller unit, as a person reads it, never its id.
        String audited = TestDatabase.owner()
                .sql("SELECT string_agg(cast(data AS text),"
                        + " ' ') FROM audit_log WHERE tenant_id = ? AND action LIKE 'retail.unit.%'")
                .param(t.tenantId())
                .query(String.class)
                .single();
        assertThat(audited)
                .contains("100.000 test-metre both", "50.000 test-piece buy")
                .doesNotContain(metre.toString())
                .doesNotContain(piece.toString());
    }

    /**
     * Issue #637: a usual pack is changed or cleared with clear_usual_pack, which items' packs never follow, and a usual
     * pack is one level only (ADR-100 note), so Roll of Metre and Metre of Roll can never both be kept.
     */
    @Test
    void aUsualPackIsChangedOrClearedAndIsOneLevelOnly() {
        UUID metre = api.unit("test-metre");
        UUID roll = RetailTestSupport.id(api.post(
                "/units",
                Map.of("name", "test-roll", "usual_pack", Map.of("size", "50", "of_unit_id", metre, "purpose", "both")),
                ADMIN));
        JsonNode changed = patch(
                        "/units/" + roll,
                        Map.of("usual_pack", Map.of("size", "100", "of_unit_id", metre, "purpose", "sell")),
                        ADMIN)
                .getBody();
        assertThat(changed.get("usual_pack").get("size").asString()).isEqualTo("100.000");
        assertThat(changed.get("usual_pack").get("purpose").asString()).isEqualTo("sell");

        // Setting and clearing at once is refused; clearing alone removes it, and clearing again changes nothing.
        Map<String, Object> both = Map.of(
                "clear_usual_pack", true, "usual_pack", Map.of("size", "100", "of_unit_id", metre, "purpose", "both"));
        assertThat(patch("/units/" + roll, both, ADMIN).getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        ResponseEntity<JsonNode> cleared = patch("/units/" + roll, Map.of("clear_usual_pack", true), ADMIN);
        assertThat(cleared.getStatusCode()).as("%s", cleared.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(cleared.getBody().has("usual_pack")).isFalse();
        int version = cleared.getBody().get("version").asInt();
        assertThat(patch("/units/" + roll, Map.of("clear_usual_pack", true), ADMIN)
                        .getBody()
                        .get("version")
                        .asInt())
                .isEqualTo(version);
        String audited = TestDatabase.owner()
                .sql("SELECT string_agg(cast(data AS text), ' ') FROM audit_log WHERE tenant_id = ?"
                        + " AND action = 'retail.unit.updated'")
                .param(t.tenantId())
                .query(String.class)
                .single();
        assertThat(audited).contains("100.000 test-metre sell");

        // Issue #699 (ADR-107): a usual pack may count another pack, a box of 2 rolls of 100 metres; only a loop is
        // refused, so Metre cannot be a pack of Roll while Roll is a pack of Metre, nor of the box of rolls.
        patch(
                "/units/" + roll,
                Map.of("usual_pack", Map.of("size", "100", "of_unit_id", metre, "purpose", "both")),
                ADMIN);
        ResponseEntity<JsonNode> cycle = patch(
                "/units/" + metre,
                Map.of("usual_pack", Map.of("size", "2", "of_unit_id", roll, "purpose", "both")),
                ADMIN);
        assertThat(cycle.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(cycle.getBody().get("errors").get(0).get("code").asString()).isEqualTo("would_loop");
        ResponseEntity<JsonNode> box = api.post(
                "/units",
                Map.of(
                        "name",
                        "test-box-of-rolls",
                        "usual_pack",
                        Map.of("size", "2", "of_unit_id", roll, "purpose", "buy")),
                ADMIN);
        assertThat(box.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(box.getBody().get("usual_pack").get("of_unit_id").asString()).isEqualTo(roll.toString());
        ResponseEntity<JsonNode> deep = patch(
                "/units/" + metre,
                Map.of(
                        "usual_pack",
                        Map.of(
                                "size",
                                "1",
                                "of_unit_id",
                                box.getBody().get("id").asString(),
                                "purpose",
                                "both")),
                ADMIN);
        assertThat(deep.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(deep.getBody().get("errors").get(0).get("code").asString()).isEqualTo("would_loop");

        // Review of #710: a loop already stored (only a direct write could leave one) ends the check in a refusal at
        // once.
        UUID bag = api.unit("test-bag");
        UUID sack = api.unit("test-sack");
        String loop = "UPDATE retail_units SET pack_size = 2, pack_of_unit_id = ?, pack_purpose = 'buy' WHERE id = ?";
        TestDatabase.owner().sql(loop).params(sack, bag).update();
        TestDatabase.owner().sql(loop).params(bag, sack).update();
        ResponseEntity<JsonNode> stored = patch(
                "/units/" + api.unit("test-bundle"),
                Map.of("usual_pack", Map.of("size", "3", "of_unit_id", bag, "purpose", "buy")),
                ADMIN);
        assertThat(stored.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(stored.getBody().get("errors").get(0).get("code").asString()).isEqualTo("would_loop");
    }

    @Test
    void aSupplierIsEditedAndSwitchedOff() {
        UUID supplier = RetailTestSupport.id(
                api.post("/suppliers", Map.of("name", "Test Supplier 01", "contact", "+256700000001"), ADMIN));
        assertThat(patch("/suppliers/" + supplier, Map.of("name", "Test Supplier 02"), READER)
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<JsonNode> edited =
                patch("/suppliers/" + supplier, Map.of("name", "Test Supplier 02", "contact", ""), ADMIN);
        assertThat(edited.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(edited.getBody().get("name").asString()).isEqualTo("Test Supplier 02");
        assertThat(edited.getBody().path("contact").isNull()
                        || edited.getBody().path("contact").isMissingNode())
                .isTrue();

        UUID second = RetailTestSupport.id(api.post("/suppliers", Map.of("name", "Test Supplier 03"), ADMIN));
        assertThat(patch("/suppliers/" + second, Map.of("name", "test supplier 02"), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.CONFLICT);

        assertThat(patch("/suppliers/" + supplier, Map.of("active", false), ADMIN)
                        .getBody()
                        .get("active")
                        .asBoolean())
                .isFalse();
        UUID product = api.product("MGT-4", 1_000, 1_500);
        ResponseEntity<JsonNode> restock = api.postKeyed(
                "/purchases",
                Map.of(
                        "supplier_id",
                        supplier,
                        "purchased_on",
                        java.time.LocalDate.now(java.time.ZoneId.of("Africa/Kampala"))
                                .toString(),
                        "payment_method",
                        "credit",
                        "lines",
                        List.of(Map.of(
                                "product_id",
                                product,
                                "cost_minor",
                                1_000,
                                "qty_by_branch",
                                List.of(Map.of("branch_id", t.headOffice(), "qty", "1"))))),
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(restock.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(actions()).contains("retail.supplier.updated");
        // The audit holds what changed and never the contact itself.
        String audited = TestDatabase.owner()
                .sql("SELECT cast(data AS text) FROM audit_log WHERE action = 'retail.supplier.updated'"
                        + " AND tenant_id = ? ORDER BY created_at LIMIT 1")
                .param(t.tenantId())
                .query(String.class)
                .single();
        assertThat(audited).doesNotContain("+256700000001");
    }

    @Test
    void aCreditBuyerIsEditedAndTheListShowsWhatIsOwed() {
        UUID buyer = RetailTestSupport.id(api.post("/customers", Map.of("name", "Test Buyer 01"), ADMIN));
        UUID product = api.product("MGT-5", 1_000, 1_500);
        api.stockUp(t.headOffice(), product, "5");
        ResponseEntity<JsonNode> sale = api.postKeyed(
                "/sales",
                Map.of(
                        "branch_id",
                        t.headOffice(),
                        "payment_method",
                        "credit",
                        "customer_id",
                        buyer,
                        "lines",
                        List.of(Map.of("product_id", product, "qty", "2"))),
                ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(sale.getStatusCode()).isEqualTo(HttpStatus.CREATED);

        JsonNode row = api.get("/customers", ADMIN).getBody().get("items").get(0);
        assertThat(row.get("balance_minor").asLong()).isEqualTo(3_000);

        assertThat(patch("/customers/" + buyer, Map.of("contact", "+256700000002"), READER)
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<JsonNode> edited =
                patch("/customers/" + buyer, Map.of("name", "Test Buyer 01B", "contact", "+256700000002"), ADMIN);
        assertThat(edited.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(edited.getBody().get("contact").asString()).isEqualTo("+256700000002");
        assertThat(edited.getBody().has("balance_minor")).isFalse();
        assertThat(api.get("/customers?query=01b", ADMIN).getBody().get("items"))
                .hasSize(1);
        assertThat(patch("/customers/" + UUID.randomUUID(), Map.of("name", "X"), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(actions()).contains("retail.customer.updated");
    }

    /** A product's code is normalised like the importer's, a duplicate says so, and the audit holds no cost. */
    @Test
    void aTypedCodeIsRefusedAndAuditHoldsNoCost() {
        api.product("MGT-6", 7_777, 9_999);
        UUID category = api.category("Test Cat Z");
        UUID unit = api.unit("kg");
        Map<String, Object> body = Map.of(
                "code",
                " MGT-6 ",
                "description",
                "Test again",
                "category_id",
                category,
                "unit_id",
                unit,
                "cost_minor",
                1,
                "sell_minor",
                2);
        ResponseEntity<JsonNode> again = api.post("/products", body, ADMIN);
        // Issue #562: the app makes every new item's code.
        assertThat(again.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(again.getBody().get("code").asString()).isEqualTo("item_code_made_by_app");
        String audited = TestDatabase.owner()
                .sql("SELECT string_agg(cast(data AS text),"
                        + " ' ') FROM audit_log WHERE tenant_id = ? AND action LIKE 'retail.product.%'")
                .param(t.tenantId())
                .query(String.class)
                .single();
        // A bare substring check can land inside a random id instead of the cost figure (a category or unit UUID
        // that happens to end in "7777"); the boundary keeps it to the figure itself, the same pattern RetailSalesIT
        // and LoanFixtures already use for this.
        assertThat(audited).doesNotContainPattern("\\b7777\\b").doesNotContain("cost");
    }

    @Test
    void aStaleOrMissingIfMatchIsRefusedOnEveryNewPatchEndpoint() {
        UUID category = api.category("Test Stale Category");
        UUID unit = api.unit("test-stale-unit");
        UUID supplier = id(api.post("/suppliers", Map.of("name", "Test Stale Supplier"), ADMIN));
        UUID buyer = id(api.post("/customers", Map.of("name", "Test Stale Buyer"), ADMIN));
        for (String path :
                List.of("/categories/" + category, "/units/" + unit, "/suppliers/" + supplier, "/customers/" + buyer)) {
            Map<String, Object> first = Map.of("name", "Test Renamed " + path.substring(1, 4));
            ResponseEntity<JsonNode> ok = patchIfMatch(path, first, ADMIN, "1");
            assertThat(ok.getStatusCode()).as(path).isEqualTo(HttpStatus.OK);
            assertThat(ok.getHeaders().getETag()).as(path).isEqualTo("\"2\"");
            assertThat(ok.getBody().get("version").asInt()).isEqualTo(2);

            ResponseEntity<JsonNode> stale =
                    patchIfMatch(path, Map.of("name", "Test Other " + path.substring(1, 4)), ADMIN, "1");
            assertThat(stale.getStatusCode()).as(path).isEqualTo(HttpStatus.CONFLICT);
            assertThat(stale.getBody().get("code").asString()).isEqualTo("version_conflict");
            assertThat(patchIfMatch(path, first, ADMIN, null).getStatusCode())
                    .as(path)
                    .isEqualTo(HttpStatus.PRECONDITION_REQUIRED);
            assertThat(patchIfMatch(path, Map.of("name", "Test Other " + path.substring(1, 4)), ADMIN, "2")
                            .getStatusCode())
                    .as(path)
                    .isEqualTo(HttpStatus.OK);
        }
    }

    @Test
    void everyCreateResponseCarriesTheETagOfTheNewRow() {
        for (String path : List.of("/categories", "/units", "/suppliers", "/customers")) {
            ResponseEntity<JsonNode> created =
                    api.post(path, Map.of("name", "Test Etag " + path.substring(1, 4)), ADMIN);
            assertThat(created.getStatusCode()).as(path).isEqualTo(HttpStatus.CREATED);
            assertThat(created.getHeaders().getETag()).as(path).isEqualTo("\"1\"");
            assertThat(created.getBody().get("version").asInt()).isEqualTo(1);
        }
    }

    /** The first update's value survives a later update that carries the version it read before. */
    @Test
    void aStaleUpdateAfterACommittedOneIsRefusedAndTheFirstValueSurvives() {
        for (Target target : targets()) {
            ResponseEntity<JsonNode> first =
                    patchIfMatch(target.path(), Map.of("name", "Test First " + target.table()), ADMIN, "1");
            assertThat(first.getStatusCode()).as(target.table()).isEqualTo(HttpStatus.OK);
            ResponseEntity<JsonNode> stale =
                    patchIfMatch(target.path(), Map.of("name", "Test Second " + target.table()), ADMIN, "1");
            assertThat(stale.getStatusCode()).as(target.table()).isEqualTo(HttpStatus.CONFLICT);
            assertThat(stale.getBody().get("code").asString()).isEqualTo("version_conflict");
            // A category name is stored in the display style (issue #698, ADR-109); the others as typed.
            String stored = target.table().equals("retail_categories")
                    ? CatalogueNames.display("Test First " + target.table())
                    : "Test First " + target.table();
            assertThat(target.row())
                    .as(target.table())
                    .containsEntry("name", stored)
                    .containsEntry("version", 2);
        }
    }

    /** Two admins read version 1 and write at once: exactly one wins and nothing is overwritten. */
    @Test
    void twoConcurrentUpdatesFromTheSameVersionLetExactlyOneWin() throws Exception {
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            for (Target target : targets()) {
                java.util.concurrent.CyclicBarrier gate = new java.util.concurrent.CyclicBarrier(2);
                List<java.util.concurrent.Future<HttpStatusCode>> calls = new java.util.ArrayList<>();
                for (String who : List.of("A", "B")) {
                    calls.add(pool.submit(() -> {
                        gate.await();
                        return patchIfMatch(
                                        target.path(),
                                        Map.of("name", "Test Racer " + who + " " + target.table()),
                                        ADMIN,
                                        "1")
                                .getStatusCode();
                    }));
                }
                List<HttpStatusCode> codes = new java.util.ArrayList<>();
                for (var call : calls) {
                    codes.add(call.get());
                }
                assertThat(codes).as(target.table()).containsExactlyInAnyOrder(HttpStatus.OK, HttpStatus.CONFLICT);
                assertThat(target.row()).as(target.table()).containsEntry("version", 2);
            }
        } finally {
            pool.shutdownNow();
        }
    }

    /** A table, one fresh row of it at version 1, and a way to read the stored row. */
    record Target(String table, String path, java.util.function.Supplier<Map<String, Object>> reader) {
        Map<String, Object> row() {
            return reader.get();
        }
    }

    private List<Target> targets() {
        List<Target> out = new java.util.ArrayList<>();
        Map<String, UUID> rows = new java.util.LinkedHashMap<>();
        rows.put("retail_categories", api.category("Test Race Category"));
        rows.put("retail_units", api.unit("test-race-unit"));
        rows.put("retail_suppliers", id(api.post("/suppliers", Map.of("name", "Test Race Supplier"), ADMIN)));
        rows.put("retail_customers", id(api.post("/customers", Map.of("name", "Test Race Buyer"), ADMIN)));
        String[] prefix = {"/categories/", "/units/", "/suppliers/", "/customers/"};
        int i = 0;
        for (var e : rows.entrySet()) {
            String table = e.getKey();
            UUID rowId = e.getValue();
            out.add(new Target(
                    table,
                    prefix[i++] + rowId,
                    () -> TestDatabase.owner()
                            .sql("SELECT name, version FROM " + table + " WHERE id = ?")
                            .param(rowId)
                            .query((rs, n) -> Map.<String, Object>of(
                                    "name", rs.getString("name"), "version", rs.getInt("version")))
                            .single()));
        }
        return out;
    }

    private static UUID id(ResponseEntity<JsonNode> r) {
        return RetailTestSupport.id(r);
    }

    /** The cursor carries the database's own lower(name), so no row is skipped or repeated at a page edge. */
    @Test
    void creditBuyersWithNonAsciiNamesPageWithoutSkippingOrRepeating() {
        List<String> names = List.of(
                "\u0130a Test Buyer", "ia Test Buyer", "\u00c9cole Test Buyer", "ecole Test Buyer", "Zed Test Buyer");
        for (String name : names) {
            api.post("/customers", Map.of("name", name), ADMIN);
        }
        List<String> seen = new java.util.ArrayList<>();
        String cursor = null;
        do {
            JsonNode page = api.get("/customers?limit=1" + (cursor == null ? "" : "&cursor=" + cursor), ADMIN)
                    .getBody();
            page.get("items").forEach(i -> seen.add(i.get("name").asString()));
            cursor = page.get("next_cursor") == null || page.get("next_cursor").isNull()
                    ? null
                    : page.get("next_cursor").asString();
        } while (cursor != null && seen.size() < 10);
        assertThat(seen).hasSize(names.size()).doesNotHaveDuplicates().containsExactlyInAnyOrderElementsOf(names);
    }

    @Test
    void aPercentOrUnderscoreInTheSearchMatchesOnlyThoseCharacters() {
        for (String name : List.of("Test 50% Buyer", "Test 50 Buyer", "Test A_B Buyer", "Test AxB Buyer")) {
            api.post("/customers", Map.of("name", name), ADMIN);
        }
        JsonNode percent = api.get("/customers?query=50%", ADMIN).getBody().get("items");
        assertThat(percent).hasSize(1);
        assertThat(percent.get(0).get("name").asString()).isEqualTo("Test 50% Buyer");
        JsonNode underscore = api.get("/customers?query=a_b", ADMIN).getBody().get("items");
        assertThat(underscore).hasSize(1);
        assertThat(underscore.get(0).get("name").asString()).isEqualTo("Test A_B Buyer");
    }

    @Test
    void creditBuyersPageByCursorAndSearchOnTheServer() {
        for (String name : List.of("Test Buyer C", "Test Buyer A", "Test Other", "Test Buyer B")) {
            api.post("/customers", Map.of("name", name), ADMIN);
        }
        JsonNode first = api.get("/customers?limit=3", ADMIN).getBody();
        assertThat(first.get("items")).hasSize(3);
        assertThat(first.get("items").get(0).get("name").asString()).isEqualTo("Test Buyer A");
        String cursor = first.get("next_cursor").asString();
        JsonNode second = api.get("/customers?limit=3&cursor=" + cursor, ADMIN).getBody();
        assertThat(second.get("items")).hasSize(1);
        assertThat(second.get("items").get(0).get("name").asString()).isEqualTo("Test Other");
        assertThat(second.get("next_cursor") == null
                        || second.get("next_cursor").isNull())
                .isTrue();
        // several words are an AND of terms in any order (ADR-039), so "buyer b" also reaches A and C, whose
        // "Buyer" starts with b; the row the person typed (the whole phrase) comes first
        // then the rows where every word starts a word, in name order
        JsonNode found = api.get("/customers?query=buyer b", ADMIN).getBody();
        assertThat(found.get("items"))
                .extracting(i -> i.get("name").asString())
                .containsExactly("Test Buyer B", "Test Buyer A", "Test Buyer C");
        JsonNode other = api.get("/customers?query=other test", ADMIN).getBody();
        assertThat(other.get("items")).hasSize(1);
        assertThat(other.get("items").get(0).get("name").asString()).isEqualTo("Test Other");
        assertThat(api.get("/customers?cursor=!!", ADMIN).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
    }
}
