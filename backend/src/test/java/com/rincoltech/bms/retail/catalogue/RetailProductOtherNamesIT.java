package com.rincoltech.bms.retail.catalogue;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static com.rincoltech.bms.retail.RetailTestSupport.SALES;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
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
 * Other names of an item (ADR-201, issue #1286; FR-RET-134): saved with the item, sent with it, found by the item and
 * stock searches after the item's own name, edited, imported from brackets, and kept to the business. Fabricated names.
 */
class RetailProductOtherNamesIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("retail-other-names", false, true);
        api = new RetailTestSupport(http, t);
    }

    /** A new item called {@code name}, with {@code alsoCalled}, in a fresh category and unit. */
    ResponseEntity<JsonNode> create(String name, List<String> alsoCalled) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("description", name);
        body.put("category_id", api.category("Test Parts " + name));
        body.put("unit_id", api.unit("pc-" + Math.abs(name.hashCode())));
        body.put("cost_minor", 100);
        body.put("sell_minor", 200);
        if (alsoCalled != null) {
            body.put("also_called", alsoCalled);
        }
        return api.post("/products", body, ADMIN);
    }

    UUID id(ResponseEntity<JsonNode> r) {
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        return UUID.fromString(r.getBody().get("id").asString());
    }

    List<String> names(JsonNode product) {
        List<String> out = new ArrayList<>();
        JsonNode list = product.get("also_called");
        if (list != null) {
            list.forEach(n -> out.add(n.asString()));
        }
        return out;
    }

    List<String> found(String path) {
        List<String> out = new ArrayList<>();
        api.get(path, SALES)
                .getBody()
                .get("items")
                .forEach(i -> out.add(i.get("description").asString()));
        return out;
    }

    ResponseEntity<JsonNode> patch(UUID id, Map<String, Object> body) {
        String etag = api.get("/products/" + id, ADMIN).getHeaders().getETag();
        return api.call(HttpMethod.PATCH, "/products/" + id, body, ADMIN, "*", Map.of("If-Match", etag));
    }

    @Test
    void frRet134AnItemKeepsItsOtherNamesInTheItemStyleWithoutRepeats() {
        ResponseEntity<JsonNode> made = create(
                "Test Chain Adjuster", List.of("test kifuba", "TEST KIFUBA", " ", "test chain adjuster", "Test Gogo"));
        UUID item = id(made);
        // A repeat (any case), a blank one and the item's own name are dropped; the rest keep their order.
        assertThat(names(made.getBody())).containsExactly("Test Kifuba", "Test Gogo");
        assertThat(names(api.get("/products/" + item, SALES).getBody())).containsExactly("Test Kifuba", "Test Gogo");
        // An item with none sends no also_called at all.
        JsonNode plain = create("Test Plain Bolt", null).getBody();
        assertThat(plain.has("also_called")).isFalse();
    }

    @Test
    void frRet134TheItemSearchFindsAnOtherNameAfterEveryOwnNameMatch() {
        create("Test Brake Shoe", List.of("Test Mpapula"));
        create("Test Mpapula Bracket", null);
        // The item named so comes first (rank 0); the one only also called so comes after it (rank 4), and says why.
        assertThat(found("/products?query=mpapula")).containsExactly("Test Mpapula Bracket", "Test Brake Shoe");
        JsonNode second =
                api.get("/products?query=mpapula", SALES).getBody().get("items").get(1);
        assertThat(names(second)).containsExactly("Test Mpapula");
        // Every word must match somewhere: one in the name and one in an other name is a match too.
        assertThat(found("/products?query=brake mpapula")).containsExactly("Test Brake Shoe");
        assertThat(found("/products?query=nothing-like-this")).isEmpty();
    }

    @Test
    void frRet134TheStockListFindsAnItemByAnOtherName() {
        create("Test Clutch Plate", List.of("Test Kalabba"));
        List<String> shown = new ArrayList<>();
        api.get("/stock?query=kalabba&branch_id=" + t.headOffice(), SALES)
                .getBody()
                .get("items")
                .forEach(i -> shown.add(i.get("description").asString()));
        assertThat(shown).containsExactly("Test Clutch Plate");
    }

    @Test
    void frRet134AnEditReplacesTheOtherNamesAndLeavingThemOutKeepsThem() {
        UUID item = id(create("Test Spark Plug", List.of("Test Old Name")));
        ResponseEntity<JsonNode> changed = patch(item, Map.of("also_called", List.of("Test New One", "Test New Two")));
        assertThat(changed.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(names(changed.getBody())).containsExactly("Test New One", "Test New Two");
        assertThat(changed.getBody().get("version").asInt()).isEqualTo(2);
        assertThat(found("/products?query=old name")).isEmpty();
        assertThat(found("/products?query=new two")).containsExactly("Test Spark Plug");

        // Left out: kept. An empty list: all removed.
        assertThat(names(patch(item, Map.of("active", true)).getBody()))
                .containsExactly("Test New One", "Test New Two");
        assertThat(patch(item, Map.of("also_called", List.of())).getBody().has("also_called"))
                .isFalse();
        Integer audited = TestDatabase.owner()
                .sql("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'retail.product.updated'"
                        + " AND jsonb_exists(data -> 'after', 'also_called')")
                .param(t.tenantId())
                .query(Integer.class)
                .single();
        assertThat(audited).isEqualTo(2);
    }

    @Test
    void frRet134MoreThanFiveOtherNamesIsRefused() {
        ResponseEntity<JsonNode> r = create("Test Many Names", List.of("A1", "B1", "C1", "D1", "E1", "F1"));
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
    }

    @Test
    void frRet134AnotherBusinessNeverFindsTheseNames() {
        create("Test Fork Seal", List.of("Test Secret Name"));
        TestDatabase.Fixture other = TestDatabase.tenant("retail-other-names-2", false, true);
        RetailTestSupport otherApi = new RetailTestSupport(http, other);
        assertThat(otherApi.get("/products?query=secret name", SALES).getBody().get("items"))
                .isEmpty();
    }

    /** Review of #1288: brackets often hold the make, so two rows that differ only by them are two items. */
    @Test
    void frRet134TheImportKeepsBracketsInTheNameAndTakesOtherNamesOnlyFromTheirColumn() {
        String csv = "description,category,unit,cost price,sell price,other_names\n"
                + "Test Ball Race (Test Make A),Test Spares,pc,60,100,\n"
                + "Test Ball Race (Test Make B),Test Spares,pc,60,100,\n"
                + "Test Hub Bolt (Test Make A),Test Spares,pc,60,100,test nkokoto / test gogo\n";
        JsonNode dry = importItems(csv, true);
        assertThat(dry.get("rows").get(0).get("message").asString()).doesNotContain("Also called");
        assertThat(dry.get("rows").get(2).get("message").asString()).contains("Also called Test Nkokoto, Test Gogo.");

        assertThat(importItems(csv, false).get("added").asInt()).isEqualTo(3);
        assertThat(found("/products?query=ball race"))
                .containsExactlyInAnyOrder("Test Ball Race (Test Make A)", "Test Ball Race (Test Make B)");
        JsonNode bolt =
                api.get("/products?query=nkokoto", SALES).getBody().get("items").get(0);
        assertThat(bolt.get("description").asString()).isEqualTo("Test Hub Bolt (Test Make A)");
        assertThat(names(bolt)).containsExactly("Test Nkokoto", "Test Gogo");
        api.get("/products?query=ball race", SALES)
                .getBody()
                .get("items")
                .forEach(i -> assertThat(names(i)).isEmpty());
    }

    /** Review of #1288: an item already held under its full name, brackets and all, is matched when its file comes again. */
    @Test
    void frRet134AnItemHeldWithBracketsInItsNameIsMatchedWhenItsFileIsImportedAgain() {
        String file = "description,category,unit,cost price,sell price\n"
                + "Test Chain Cover (Test Kifuba),Test Spares,piece,60,100\n";
        assertThat(importItems(file, false).get("added").asInt()).isEqualTo(1);
        JsonNode applied = importItems(file, false);
        assertThat(applied.get("added").asInt()).isZero();
        assertThat(applied.get("skipped").asInt()).isEqualTo(1);
        assertThat(found("/products?query=chain cover")).containsExactly("Test Chain Cover (Test Kifuba)");

        ResponseEntity<JsonNode> stock = api.post(
                "/products/import?dry_run=true",
                Map.of(
                        "csv",
                        "description,category,unit,qty,cost price,sell price,stock_only\n"
                                + "Test Chain Cover (Test Kifuba),Test Spares,piece,4,60,100,yes\n",
                        "branch_id",
                        t.headOffice()),
                IMPORTER + ",retail.stocktake.commit");
        assertThat(stock.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(stock.getBody().get("rows").get(0).get("outcome").asString()).isEqualTo("stock");
    }

    /** Review of #1288: the cursor carries the rank of a row found only by an other name. */
    @Test
    void frRet134LoadMoreGoesOnThroughItemsFoundOnlyByAnOtherName() {
        for (String n : List.of("Test Item One", "Test Item Two", "Test Item Three")) {
            create(n, List.of("Test Shared Name"));
        }
        List<String> all = new ArrayList<>();
        String cursor = "";
        for (int page = 0; page < 3; page++) {
            JsonNode body =
                    api.get("/products?query=shared&limit=1" + cursor, SALES).getBody();
            body.get("items").forEach(i -> all.add(i.get("description").asString()));
            JsonNode next = body.get("next_cursor");
            cursor = next == null || next.isNull() ? "" : "&cursor=" + next.asString();
        }
        assertThat(all).containsExactlyInAnyOrder("Test Item One", "Test Item Two", "Test Item Three");
    }

    @Test
    void frRet134ARenameToAnOtherNameDropsItAndALetterOnlyTheDatabaseFoldsIsARepeat() {
        UUID item = id(create("Test Fork Oil", List.of("Test Local", "Test Second")));
        assertThat(names(patch(item, Map.of("description", "Test Local")).getBody()))
                .containsExactly("Test Second");
        // The crossed l folds to l in bms_fold but not in Java: kept once, never a 500.
        assertThat(names(create("Test Crossed", List.of("Test \u0141os", "Test Los"))
                        .getBody()))
                .containsExactly("Test \u0141os");
    }

    private static final String IMPORTER = ADMIN + ",core.settings.manage";

    private JsonNode importItems(String csv, boolean dryRun) {
        ResponseEntity<JsonNode> r = api.post("/products/import?dry_run=" + dryRun, Map.of("csv", csv), IMPORTER);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.OK);
        return r.getBody();
    }
}
