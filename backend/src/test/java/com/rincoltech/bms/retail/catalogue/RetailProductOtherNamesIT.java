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

    @Test
    void frRet134TheImportTakesWordsInBracketsAsOtherNamesButKeepsASizeInTheName() {
        String csv = "description,category,unit,cost price,sell price,also called\n"
                + "Test Chain Adjuster (test kifuba / test gogo),Test Spares,pc,60,100,\n"
                + "Test Bulb (60W),Test Spares,pc,60,100,\n"
                + "Test Hub Bolt,Test Spares,pc,60,100,test nkokoto\n";
        ResponseEntity<JsonNode> dry =
                api.post("/products/import?dry_run=true", Map.of("csv", csv), ADMIN + ",core.settings.manage");
        assertThat(dry.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(dry.getBody().get("rows").get(0).get("message").asString())
                .contains("Also called Test Kifuba, Test Gogo.");

        ResponseEntity<JsonNode> applied =
                api.post("/products/import?dry_run=false", Map.of("csv", csv), ADMIN + ",core.settings.manage");
        assertThat(applied.getBody().get("added").asInt()).isEqualTo(3);
        JsonNode adjuster =
                api.get("/products?query=gogo", SALES).getBody().get("items").get(0);
        assertThat(adjuster.get("description").asString()).isEqualTo("Test Chain Adjuster");
        assertThat(names(adjuster)).containsExactly("Test Kifuba", "Test Gogo");
        assertThat(found("/products?query=60w")).containsExactly("Test Bulb (60W)");
        assertThat(found("/products?query=nkokoto")).containsExactly("Test Hub Bolt");
    }
}
