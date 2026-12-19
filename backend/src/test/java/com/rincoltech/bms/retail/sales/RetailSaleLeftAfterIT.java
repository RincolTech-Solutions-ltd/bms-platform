package com.rincoltech.bms.retail.sales;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1277 (AppSheet parity gap 9, FR-RET-03): the read of one sale says, on each line, the shop's stock of the item just
 * after that line's movement, the movement's balance after as the item page shows it (issue #813); a later sale never changes
 * what an earlier one says, a reader without retail.stock.read in the branch gets no figure, and the lists carry none.
 * Fabricated items and quantities.
 */
class RetailSaleLeftAfterIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    RetailTestSupport api;
    UUID hq;
    UUID product;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("leftafter", false, true);
        api = new RetailTestSupport(http, t);
        hq = t.headOffice();
        product = api.product("LFT-1", 600, 1_000);
        api.stockUp(hq, product, "20");
    }

    UUID sold(String qty) {
        ResponseEntity<JsonNode> sale = api.sell(hq, "cash", product, qty);
        assertThat(sale.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(sale);
    }

    JsonNode firstLine(UUID sale, String permissions) {
        ResponseEntity<JsonNode> read = api.get("/sales/" + sale, permissions);
        assertThat(read.getStatusCode()).isEqualTo(HttpStatus.OK);
        return read.getBody().get("lines").get(0);
    }

    @Test
    void eachSaleSaysWhatWasLeftJustAfterItWhateverCameLater() {
        UUID first = sold("3");
        UUID second = sold("5");

        assertThat(firstLine(first, ADMIN).get("left_after_qty").asString()).isEqualTo("17.000");
        assertThat(firstLine(second, ADMIN).get("left_after_qty").asString()).isEqualTo("12.000");
    }

    @Test
    void aVoidedSaleKeepsWhatWasLeftWhenItWasMade() {
        UUID sale = sold("4");
        assertThat(api.post("/sales/" + sale + "/void", java.util.Map.of("reason", "Typed twice"), ADMIN)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);

        assertThat(firstLine(sale, ADMIN).get("left_after_qty").asString()).isEqualTo("16.000");
    }

    @Test
    void aReaderWithoutTheStockOfTheBranchGetsNoFigure() {
        UUID sale = sold("2");

        assertThat(firstLine(sale, "retail.sale.read,retail.sale.all_sellers").has("left_after_qty"))
                .isFalse();
    }

    @Test
    void theListOfSalesCarriesNoFigure() {
        sold("1");

        JsonNode items = api.get("/sales", ADMIN).getBody().get("items");
        assertThat(items).isNotEmpty();
        for (JsonNode s : items) {
            for (JsonNode l : s.get("lines")) {
                assertThat(l.has("left_after_qty")).isFalse();
            }
        }
    }
}
