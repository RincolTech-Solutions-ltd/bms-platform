package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.CASHIER;
import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.daysAgo;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import com.rincoltech.bms.testsupport.Api;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * FR-RET-106, ADR-148 as amended (issue #1042): the Owner's setting {@code require_change_reasons}. Off (the default for every
 * business, the pilot shop being the baseline) a change is accepted without a reason and keeps a fixed one the Controls page groups by,
 * while the permissions, the minimum profit and the 7-day rule refuse exactly as before; on, every missing reason is refused
 * as it was before issue #1042. Every name and amount is fabricated.
 */
class RetailChangeReasonsIT extends IntegrationTest {

    /** The sales role with the price override, as V41 gives it. */
    static final String CLERK = RetailTestSupport.SALES + ",retail.price.override";

    static final String CONTROLS = RetailTestSupport.ADMIN + ",retail.controls.read";

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    RetailTestSupport api;
    UUID hq;
    /** Cost 30 and sell 100. */
    UUID pen;

    UUID owner;
    String ownerEmail;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("change-reasons", false, true);
        cb = new CashbookTestSupport(http, t);
        api = cb.api;
        hq = t.headOffice();
        pen = api.product("CR-PEN", 30, 100);
        api.stockUp(hq, pen, "100");
        ownerEmail = Api.email("cr-owner");
        owner = Api.staff(t, ownerEmail, new Api.Role("tenant_admin", null));
        TestDatabase.owner()
                .sql("UPDATE users SET is_owner = true WHERE id = ?")
                .param(owner)
                .update();
    }

    // ---- helpers ---------------------------------------------------------------------------

    JsonNode settings() {
        HttpHeaders h = api.headers("core.settings.read", "*", Map.of());
        return http.exchange("/api/v1/settings", HttpMethod.GET, new HttpEntity<>(h), JsonNode.class)
                .getBody();
    }

    ResponseEntity<JsonNode> patchReasons(UUID by, boolean on) {
        HttpHeaders h = api.headers("core.settings.manage,core.settings.read", "*", Map.of());
        h.set("X-Dev-User-Id", by.toString());
        h.add("If-Match", "\"" + settings().get("version").asInt() + "\"");
        return http.exchange(
                "/api/v1/settings",
                HttpMethod.PATCH,
                new HttpEntity<>(Map.of("require_change_reasons", on), h),
                JsonNode.class);
    }

    void reasonsOn() {
        ResponseEntity<JsonNode> r = patchReasons(owner, true);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(r.getBody().get("require_change_reasons").asBoolean()).isTrue();
    }

    void priceLists() {
        String etag = api.get("/settings/capabilities", "core.settings.manage")
                .getHeaders()
                .getETag();
        ResponseEntity<JsonNode> r = api.call(
                HttpMethod.PUT,
                "/settings/capabilities",
                Map.of("price_lists", true),
                "core.settings.manage",
                "*",
                etag == null ? Map.of() : Map.of("If-Match", etag));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
    }

    /** A cash sale of one pen at a typed price, with or without the reason. */
    ResponseEntity<JsonNode> sellAt(String perms, long price, String reason) {
        Map<String, Object> line = new LinkedHashMap<>();
        line.put("product_id", pen);
        line.put("qty", "1");
        line.put("unit_price_minor", price);
        if (reason != null) {
            line.put("price_override_reason", reason);
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", hq);
        body.put("payment_method", "cash");
        body.put("lines", List.of(line));
        return api.postKeyed("/sales", body, perms, "*", UUID.randomUUID().toString());
    }

    /** A keyed POST with the body exactly as given: the test support adds no date reason to it. */
    ResponseEntity<JsonNode> send(String path, Map<String, Object> body, String permissions) {
        return http.exchange(
                RetailTestSupport.BASE + path,
                HttpMethod.POST,
                new HttpEntity<>(
                        body,
                        api.headers(
                                permissions,
                                "*",
                                Map.of("Idempotency-Key", UUID.randomUUID().toString()))),
                JsonNode.class);
    }

    /** The audit export (FR-AUD-04) of one action, as CSV: who, when and the before and after values of each change. */
    String exported(String action) {
        ResponseEntity<String> csv = http.exchange(
                "/api/v1/audit-events/export",
                HttpMethod.POST,
                new HttpEntity<>(
                        Map.of("action", action), api.headers("core.audit.read,core.audit.export", "*", Map.of())),
                String.class);
        assertThat(csv.getStatusCode()).isEqualTo(HttpStatus.OK);
        return csv.getBody();
    }

    static String code(ResponseEntity<JsonNode> r) {
        return r.getBody().get("code").asString();
    }

    static String field(ResponseEntity<JsonNode> r) {
        return r.getBody().get("errors").get(0).get("field").asString();
    }

    // ---- the setting -----------------------------------------------------------------------

    @Test
    void frRet106TheSettingIsOffByDefaultOnlyTheOwnerTurnsItOnItIsAuditedAndMeCarriesIt() {
        assertThat(settings().get("require_change_reasons").asBoolean()).isFalse();

        UUID admin = Api.staff(t, Api.email("cr-admin"), new Api.Role("tenant_admin", null));
        ResponseEntity<JsonNode> refused = patchReasons(admin, true);
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(code(refused)).isEqualTo("owner_only");
        assertThat(settings().get("require_change_reasons").asBoolean()).isFalse();

        Api tenantApi = Api.tenant(http, t.slug());
        String token = tenantApi.signIn(owner, ownerEmail, Api.PASSWORD, null).accessToken();
        assertThat(tenantApi
                        .get("/api/v1/me", token)
                        .getBody()
                        .get("require_change_reasons")
                        .asBoolean())
                .isFalse();

        reasonsOn();
        assertThat(settings().get("require_change_reasons").asBoolean()).isTrue();
        assertThat(cb.auditPayloads("core.settings.updated"))
                .anySatisfy(p -> assertThat(p).contains("require_change_reasons"));
        assertThat(tenantApi
                        .get("/api/v1/me", token)
                        .getBody()
                        .get("require_change_reasons")
                        .asBoolean())
                .isTrue();

        ResponseEntity<JsonNode> back = patchReasons(owner, false);
        assertThat(back.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(back.getBody().get("require_change_reasons").asBoolean()).isFalse();
    }

    // ---- a sale line at another price (the screen of issue #1042) ---------------------------

    @Test
    void frRet106ASaleLineAtAnotherPriceKeepsSoldAtAnotherPriceByDefaultAndNeedsAReasonWhenOn() {
        priceLists();
        ResponseEntity<JsonNode> sold = sellAt(CLERK, 85, null);
        assertThat(sold.getStatusCode()).as("%s", sold.getBody()).isEqualTo(HttpStatus.CREATED);
        JsonNode line = sold.getBody().get("lines").get(0);
        assertThat(line.get("unit_price_minor").asLong()).isEqualTo(85);
        assertThat(line.get("price").get("source").asString()).isEqualTo("override");
        assertThat(line.get("price").get("resolved_unit_price_minor").asLong()).isEqualTo(100);
        assertThat(line.get("price").get("override_reason").asString()).isEqualTo("Sold at another price");
        // A short note is kept as typed.
        JsonNode noted = sellAt(CLERK, 85, "ok").getBody();
        assertThat(noted.get("lines").get(0).get("price").get("override_reason").asString())
                .isEqualTo("ok");
        // The Controls page still counts both, and groups the one with no note under the fixed reason.
        JsonNode records = api.get("/controls/records?metric=price_overrides&reason=sold at another price", CONTROLS)
                .getBody()
                .get("items");
        assertThat(records).hasSize(1);
        assertThat(records.get(0).get("reason").asString()).isEqualTo("Sold at another price");
        assertThat(records.get(0).get("user_id").asString())
                .isEqualTo(api.userId().toString());
        assertThat(records.get(0).has("at")).isTrue();

        // Rules, not reasons: the permission and the minimum profit refuse as before.
        ResponseEntity<JsonNode> noPermission = sellAt(RetailTestSupport.SALES, 85, null);
        assertThat(noPermission.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<JsonNode> belowCost = sellAt(CLERK, 20, null);
        assertThat(belowCost.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(belowCost)).isEqualTo("price_below_cost");

        reasonsOn();
        ResponseEntity<JsonNode> noReason = sellAt(CLERK, 85, null);
        assertThat(noReason.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(code(noReason)).isEqualTo("override_reason_required");
        assertThat(code(sellAt(CLERK, 85, "ok"))).isEqualTo("override_reason_required");
    }

    // ---- the list price --------------------------------------------------------------------

    @Test
    void frRet106APriceChangeKeepsPriceChangedWithTheOldAndNewPricesByDefaultAndNeedsAReasonWhenOn() {
        ResponseEntity<JsonNode> changed = api.editPrices(pen, Map.of("sell_minor", 120), RetailTestSupport.ADMIN);
        assertThat(changed.getStatusCode()).as("%s", changed.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode manual = null;
        for (JsonNode c : api.get("/products/" + pen + "/price-history", RetailTestSupport.ADMIN)
                .getBody()
                .get("items")) {
            if (c.get("source").asString().equals("manual")) {
                manual = c;
            }
        }
        assertThat(manual).isNotNull();
        assertThat(manual.get("reason").asString()).isEqualTo("Price changed");
        assertThat(manual.get("old_sell_minor").asLong()).isEqualTo(100);
        assertThat(manual.get("new_sell_minor").asLong()).isEqualTo(120);
        assertThat(manual.get("by").asString()).isEqualTo(api.userId().toString());
        // The audit export keeps who, when and the price before and after.
        String csv = exported("retail.product.price_changed");
        assertThat(csv).startsWith("id,created_at,actor_user_id");
        assertThat(csv).contains(api.userId().toString()).contains("100").contains("120");

        reasonsOn();
        ResponseEntity<JsonNode> refused = api.editPrices(pen, Map.of("sell_minor", 130), RetailTestSupport.ADMIN);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(field(refused)).isEqualTo("reason");
    }

    // ---- deleting and editing a sale ----------------------------------------------------------

    /** A quantity put right on My stock (issue #1476): 100 to 90 to 80, with or without a code or words. */
    ResponseEntity<JsonNode> correct(String from, String to, String reasonCode, String note) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", hq);
        body.put("product_id", pen);
        body.put("new_qty", to);
        body.put("expected_qty", from);
        if (reasonCode != null) {
            body.put("reason_code", reasonCode);
        }
        if (note != null) {
            body.put("note", note);
        }
        return send("/stock/corrections", body, RetailTestSupport.ADMIN);
    }

    @Test
    void frRet106AStockCorrectionKeepsQuantityChangedByDefaultAndNeedsAReasonWhenOn() {
        ResponseEntity<JsonNode> corrected = correct("100", "90", null, null);
        assertThat(corrected.getStatusCode()).as("%s", corrected.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(corrected.getBody().get("reason_code").asString()).isEqualTo("quantity_changed");
        assertThat(corrected.getBody().get("old_qty").asString()).isEqualTo("100.000");
        assertThat(corrected.getBody().get("new_qty").asString()).isEqualTo("90.000");
        // Still a correction, not a loss: the history line says so, with the fixed reason and both quantities.
        JsonNode history = api.get("/stock/movements?product_id=" + pen + "&branch_id=" + hq, RetailTestSupport.ADMIN)
                .getBody()
                .get("items");
        JsonNode line = history.get(history.size() - 1);
        assertThat(line.get("source_type").asString()).isEqualTo("retail.stock_correction");
        assertThat(line.get("note").asString()).isEqualTo("Quantity changed");
        assertThat(line.get("correction").get("old_qty").asString()).isEqualTo("100.000");
        assertThat(exported("retail.stock.corrected")).contains("quantity_changed");

        reasonsOn();
        ResponseEntity<JsonNode> refused = correct("90", "80", null, null);
        assertThat(refused.getStatusCode()).as("%s", refused.getBody()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(field(refused)).isEqualTo("reason_code");
        assertThat(code(correct("90", "80", "other", " "))).isEqualTo("validation_failed");
        // The person's own words are a reason too, kept and shown as they were written.
        ResponseEntity<JsonNode> own = correct("90", "80", "other", "Ten were in the wrong box");
        assertThat(own.getStatusCode()).as("%s", own.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(own.getBody().get("reason_code").asString()).isEqualTo("other");
        JsonNode after = api.get("/stock/movements?product_id=" + pen + "&branch_id=" + hq, RetailTestSupport.ADMIN)
                .getBody()
                .get("items");
        assertThat(after.get(after.size() - 1).get("note").asString()).isEqualTo("Ten were in the wrong box");
        assertThat(correct("80", "70", "miscount", null).getStatusCode()).isEqualTo(HttpStatus.CREATED);
    }

    @Test
    void frRet106DeletingOrEditingASaleKeepsAFixedReasonByDefaultAndNeedsOneWhenOn() {
        UUID first = RetailTestSupport.id(api.sell(hq, "cash", pen, "1"));
        UUID second = RetailTestSupport.id(api.sell(hq, "cash", pen, "1"));
        UUID third = RetailTestSupport.id(api.sell(hq, "cash", pen, "1"));
        UUID fourth = RetailTestSupport.id(api.sell(hq, "cash", pen, "1"));
        Map<String, Object> newPrice = Map.of("lines", List.of(Map.of("line_no", 1, "unit_price_minor", 90)));

        ResponseEntity<JsonNode> voided = api.post("/sales/" + first + "/void", Map.of(), RetailTestSupport.ADMIN);
        assertThat(voided.getStatusCode()).as("%s", voided.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(voided.getBody().get("void_reason").asString()).isEqualTo("Voided");
        // The audit export keeps who, when, the status before and after and the fixed reason.
        assertThat(exported("retail.sale.voided"))
                .contains(api.userId().toString())
                .contains(first.toString())
                .contains("completed")
                .contains("Voided");
        ResponseEntity<JsonNode> edited = api.postKeyed(
                "/sales/" + second + "/edit",
                newPrice,
                RetailTestSupport.ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(edited.getStatusCode()).as("%s", edited.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(edited.getBody().get("lines").get(0).get("unit_price_minor").asLong())
                .isEqualTo(90);
        // Who may delete a sale is unchanged.
        assertThat(api.post("/sales/" + third + "/void", Map.of(), RetailTestSupport.SALES)
                        .getStatusCode())
                .isEqualTo(HttpStatus.FORBIDDEN);

        reasonsOn();
        ResponseEntity<JsonNode> voidRefused = api.post("/sales/" + third + "/void", Map.of(), RetailTestSupport.ADMIN);
        assertThat(voidRefused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(field(voidRefused)).isEqualTo("reason");
        ResponseEntity<JsonNode> editRefused = api.postKeyed(
                "/sales/" + fourth + "/edit",
                newPrice,
                RetailTestSupport.ADMIN,
                "*",
                UUID.randomUUID().toString());
        assertThat(editRefused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(field(editRefused)).isEqualTo("reason");
    }

    // ---- an earlier date ---------------------------------------------------------------------

    @Test
    void frRet106TheOwnersEarlierDateKeepsEarlierDateByDefaultTheSevenDayRuleStaysAndOnNeedsAReason() {
        UUID[] rent = cb.categoryWithItem("Premises", "Shop rent", false);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", hq);
        body.put("category_id", rent[0]);
        body.put("item_id", rent[1]);
        body.put("amount_minor", 4_000);
        body.put("business_date", daysAgo(10).toString());

        ResponseEntity<JsonNode> backdated = send("/expenses", body, ALL);
        assertThat(backdated.getStatusCode()).as("%s", backdated.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(backdated.getBody().get("business_date").asString())
                .isEqualTo(daysAgo(10).toString());
        assertThat(cb.auditPayloads("retail.entry.backdated"))
                .anyMatch(a ->
                        a.contains("Earlier date") && a.contains(daysAgo(10).toString()));
        // A day older than the last 7 is still the owner's alone, with or without a reason.
        ResponseEntity<JsonNode> cashier = send("/expenses", body, CASHIER);
        assertThat(cashier.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(code(cashier)).isEqualTo("date_not_today");

        reasonsOn();
        ResponseEntity<JsonNode> noReason = send("/expenses", body, ALL);
        assertThat(noReason.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(field(noReason)).isEqualTo("date_reason");
    }

    // ---- a cash book void ----------------------------------------------------------------------

    @Test
    void frRet106ACashBookVoidKeepsVoidedByDefaultAndNeedsAReasonWhenOn() {
        UUID[] rent = cb.categoryWithItem("Premises", "Shop rent", false);
        UUID first = RetailTestSupport.id(cb.expense(hq, rent[0], rent[1], 1_000, null));
        UUID second = RetailTestSupport.id(cb.expense(hq, rent[0], rent[1], 2_000, null));

        ResponseEntity<JsonNode> voided =
                cb.post("/expenses/" + first + "/void", Map.of(), CashbookTestSupport.CASHBOOK_ADMIN);
        assertThat(voided.getStatusCode()).as("%s", voided.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(cb.auditPayloads("retail.expense.voided")).anyMatch(a -> a.contains("Voided"));

        reasonsOn();
        ResponseEntity<JsonNode> refused =
                cb.post("/expenses/" + second + "/void", Map.of(), CashbookTestSupport.CASHBOOK_ADMIN);
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(field(refused)).isEqualTo("reason");
    }

    // ---- an entry kept on the phone --------------------------------------------------------------

    /** A usage entry sent with an offline block saying when it was made, with no reason. */
    ResponseEntity<JsonNode> usageMadeAt(java.time.Instant made) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", hq);
        body.put("kind", "used");
        body.put("lines", List.of(Map.of("product_id", pen, "qty", "1")));
        body.put(
                "offline",
                Map.of(
                        "occurred_at",
                        made.toString(),
                        "online_as_of",
                        made.minusSeconds(60).toString()));
        return api.postKeyed(
                "/usage", body, RetailTestSupport.ADMIN, "*", UUID.randomUUID().toString());
    }

    /**
     * FR-RET-106, ADR-148 (review of 799e4e8): an entry kept on the phone is judged by the setting as it was when it was
     * made. Made before the Owner turned reasons on, it is kept with "Used"; made after, it is refused as any request is, so
     * an offline block alone never gets past the check.
     */
    @Test
    void frRet106AnEntryKeptOfflineIsJudgedByTheSettingWhenItWasMade() {
        java.time.Instant before = java.time.Instant.now().minusSeconds(600);
        reasonsOn();
        ResponseEntity<JsonNode> earlier = usageMadeAt(before);
        assertThat(earlier.getStatusCode()).as("%s", earlier.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(earlier.getBody().get("reason").asString()).isEqualTo("Used");
        // A time ahead of the server is taken as now (OfflineEntry), which is after the Owner's tick.
        ResponseEntity<JsonNode> later = usageMadeAt(java.time.Instant.now().plusSeconds(30));
        assertThat(later.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(field(later)).isEqualTo("reason");
    }
}
