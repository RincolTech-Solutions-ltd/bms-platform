package com.rincoltech.bms.retail.catalogue;

import static com.rincoltech.bms.retail.RetailTestSupport.ADMIN;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import com.rincoltech.bms.testsupport.KeyOwnership;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * A price change sent with an Idempotency-Key (issue #1055, ADR-152), as a change kept on the phone offline is sent: the key
 * is its maker's (issue #852, ADR-026 decision 5). The same change under the same key from another person in the business is
 * refused and changes nothing; its maker's retry is answered again. Fabricated items and prices.
 */
class RetailPriceChangeKeyIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    @Test
    void NFR_OFF_14_anotherPersonsKeyOnAPriceChangeIsRefusedAndItsMakersRetryReplays() {
        TestDatabase.Fixture t = TestDatabase.tenant("retail-price-key", false, true);
        RetailTestSupport api = new RetailTestSupport(http, t);
        RetailTestSupport someoneElse = new RetailTestSupport(http, t);
        UUID product = api.product("PK-1", 600, 1_000);
        String etag = api.get("/products/" + product, ADMIN).getHeaders().getETag();
        String key = UUID.randomUUID().toString();
        Map<String, Object> body = Map.of("sell_minor", 1_200, "reason", "Test new price");
        Map<String, String> headers = Map.of("If-Match", etag, "Idempotency-Key", key);

        ResponseEntity<JsonNode> made =
                api.call(HttpMethod.POST, "/products/" + product + "/prices", body, ADMIN, "*", headers);
        assertThat(made.getStatusCode()).as("%s", made.getBody()).isEqualTo(HttpStatus.OK);

        KeyOwnership.refused(
                someoneElse.call(HttpMethod.POST, "/products/" + product + "/prices", body, ADMIN, "*", headers),
                made,
                // The item is in the path the other person sent, so its id was theirs already.
                body,
                product);
        assertThat(KeyOwnership.holders(t.tenantId(), key)).containsExactly(api.userId());
        KeyOwnership.replayed(
                api.call(HttpMethod.POST, "/products/" + product + "/prices", body, ADMIN, "*", headers), made);
        assertThat(TestDatabase.owner()
                        .sql("SELECT count(*) FROM retail_price_history WHERE tenant_id = ? AND product_id = ?"
                                + " AND source = 'manual'")
                        .params(t.tenantId(), product)
                        .query(Long.class)
                        .single())
                .isEqualTo(1);
    }
}
