package com.rincoltech.bms.retail;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.retail.cashbook.CashbookTestSupport;
import com.rincoltech.bms.retail.stock.OfflineEntry;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1864 (ADR-067 decision 13(c), ADR-261 decision 6): an earlier day chosen with no internet on Banking, Withdrawals,
 * Advances, Repayments, Move stock and Buy stock travels with its reason beside the offline block, and the server judges it as the
 * same entry sent online ({@link OfflineEntry#unlessChosen}, then {@code EntryDates.check}): booked on that day, its journal
 * included, and audited with its reason for the owner; refused, with nothing written, for anyone without the backdate permission
 * and for a day in a closed month; and, with no reason, dated the day the entry was made as before, whatever date came with it
 * (an older phone). One form per run. Fabricated names and amounts.
 */
class RetailOfflineChosenDayIT extends IntegrationTest {

    static final ZoneId ZONE = BusinessClock.DEFAULT_ZONE;

    /** The owner: everything, the backdate permission included. */
    static final String OWNER = ALL + "," + OfflineEntry.BACKDATE;

    /** Each form's route (the repayment's advance is added in setUp), its table and the field of its day. */
    static final Map<String, String[]> FORMS = Map.of(
            "banking", new String[] {"/bankings", "retail_cash_bankings", "business_date"},
            "withdrawal", new String[] {"/withdrawals", "retail_cash_withdrawals", "business_date"},
            "advance", new String[] {"/advances", "retail_advances", "business_date"},
            "repayment", new String[] {"/repayments", "retail_advance_repayments", "paid_on"},
            "transfer", new String[] {"/transfers", "retail_transfers", "transfer_date"},
            "purchase", new String[] {"/purchases", "retail_purchases", "purchased_on"});

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;
    UUID product;
    UUID party;
    UUID advance;
    LocalDate today;
    LocalDate yesterday;
    LocalDate chosen;
    LocalDate far;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("offline-chosen-day", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        today = LocalDate.now(ZONE);
        yesterday = today.minusDays(1);
        chosen = today.minusDays(3);
        far = today.minusMonths(3);
        product = cb.api.product("TEST-1864", 100, 150);
        assertThat(cb.restock(hq, product, 100, 150, "500", "cash", today.minusDays(12))
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        party = cb.party("Test Owner 1864", "owner");
        // The advance the repayments pay, dated online on the far day so a repayment may be dated any day since.
        Map<String, Object> adv = new LinkedHashMap<>();
        adv.put("branch_id", hq);
        adv.put("party_id", party);
        adv.put("principal_minor", 100_000);
        adv.put("business_date", far.toString());
        adv.put("date_reason", "Test advance entered late");
        ResponseEntity<JsonNode> made =
                cb.api.postKeyed("/advances", adv, OWNER, "*", UUID.randomUUID().toString());
        assertThat(made.getStatusCode()).as("%s", made.getBody()).isEqualTo(HttpStatus.CREATED);
        advance = RetailTestSupport.id(made);
    }

    String path(String form) {
        return form.equals("repayment") ? "/advances/" + advance + "/repayments" : FORMS.get(form)[0];
    }

    String field(String form) {
        return FORMS.get(form)[2];
    }

    long rows(String form) {
        return TestDatabase.owner()
                .sql("SELECT count(*) FROM " + FORMS.get(form)[1] + " WHERE tenant_id = ?")
                .param(t.tenantId())
                .query(Long.class)
                .single();
    }

    /** Made on the phone yesterday at noon, the phone last online an hour before. */
    Map<String, Object> offline() {
        Instant made = yesterday.atTime(12, 0).atZone(ZONE).toInstant();
        Map<String, Object> o = new LinkedHashMap<>();
        o.put("occurred_at", made.toString());
        o.put("online_as_of", made.minus(Duration.ofHours(1)).toString());
        return o;
    }

    /** The body the phone sends for {@code form}, kept offline yesterday, naming {@code day} with {@code reason} (either may be null). */
    Map<String, Object> body(String form, LocalDate day, String reason) {
        Map<String, Object> b = new LinkedHashMap<>();
        switch (form) {
            case "banking" -> {
                b.put("branch_id", hq);
                b.put("amount_minor", 3_000);
                b.put("reference", "Test slip 1864");
            }
            case "withdrawal" -> {
                b.put("branch_id", hq);
                b.put("amount_minor", 1_000);
                b.put("purpose", "Test purpose");
            }
            case "advance" -> {
                b.put("branch_id", hq);
                b.put("party_id", party);
                b.put("principal_minor", 2_000);
            }
            case "repayment" -> {
                b.put("branch_id", hq);
                b.put("amount_minor", 1_000);
                b.put("method", "cash");
            }
            case "transfer" -> {
                b.put("from_branch_id", hq);
                b.put("to_branch_id", t.secondBranch());
                b.put("lines", List.of(Map.of("product_id", product, "qty", "2")));
            }
            case "purchase" -> {
                Map<String, Object> line = new LinkedHashMap<>();
                line.put("product_id", product);
                line.put("cost_minor", 100);
                line.put("sell_minor", 150);
                line.put("qty_by_branch", List.of(Map.of("branch_id", hq, "qty", "3")));
                b.put("payment_method", "cash");
                b.put("lines", List.of(line));
                // Required by the route: the form's day when none was chosen.
                b.put("purchased_on", (day == null ? yesterday : day).toString());
            }
            default -> throw new IllegalArgumentException(form);
        }
        if (day != null) {
            b.put(field(form), day.toString());
        }
        // Named even when null: RetailTestSupport gives an earlier date without the field a reason of its own.
        b.put("date_reason", reason);
        b.put("offline", offline());
        return b;
    }

    ResponseEntity<JsonNode> send(String form, Map<String, Object> body, String permissions) {
        return cb.api.postKeyed(
                path(form), body, permissions, "*", UUID.randomUUID().toString());
    }

    /** The days of the journal entries a record posted. */
    List<LocalDate> journalDays(UUID source) {
        return TestDatabase.owner()
                .sql("SELECT entry_date FROM journal_entries WHERE tenant_id = ? AND source_id = ?")
                .params(t.tenantId(), source)
                .query(LocalDate.class)
                .list();
    }

    @ParameterizedTest
    @ValueSource(strings = {"banking", "withdrawal", "advance", "repayment", "transfer", "purchase"})
    void theOwnersEarlierDayWithItsReasonIsBookedOnThatDay(String form) {
        ResponseEntity<JsonNode> r = send(form, body(form, chosen, "Test slip found late"), OWNER);
        assertThat(r.getStatusCode()).as("%s %s", form, r.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(r.getBody().get(field(form)).asString()).as(form).isEqualTo(chosen.toString());
        UUID id = RetailTestSupport.id(r);
        assertThat(journalDays(id)).as(form).isNotEmpty().containsOnly(chosen);
        assertThat(cb.auditPayloads("retail.entry.backdated"))
                .as(form)
                .anySatisfy(p -> assertThat(p).contains(chosen.toString()).contains("Test slip found late"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"banking", "withdrawal", "advance", "repayment", "transfer", "purchase"})
    void anEarlierDayFromSomeoneWithoutTheBackdatePermissionIsRefusedAndNothingIsWritten(String form) {
        String staff = Arrays.stream(ALL.split(","))
                .filter(p -> !p.equals(OfflineEntry.BACKDATE))
                .collect(Collectors.joining(","));
        long before = rows(form);
        ResponseEntity<JsonNode> r = send(form, body(form, chosen, "Test slip found late"), staff);
        assertThat(r.getStatusCode()).as("%s %s", form, r.getBody()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(r.getBody().toString()).as(form).contains("date_not_today").contains("Only the owner");
        assertThat(rows(form)).as(form).isEqualTo(before);
    }

    @ParameterizedTest
    @ValueSource(strings = {"banking", "withdrawal", "advance", "repayment", "transfer", "purchase"})
    void anEarlierDayInAClosedMonthIsRefusedAndNothingIsWritten(String form) {
        TestDatabase.owner()
                .sql("""
                        INSERT INTO gl_periods (id, tenant_id, year, month, status) VALUES (?, ?, ?, ?, 'closed')
                        ON CONFLICT (tenant_id, year, month) DO UPDATE SET status = 'closed'
                        """)
                .params(UUID.randomUUID(), t.tenantId(), far.getYear(), far.getMonthValue())
                .update();
        long before = rows(form);
        ResponseEntity<JsonNode> r = send(form, body(form, far, "Test slip found late"), OWNER);
        assertThat(r.getStatusCode().is4xxClientError())
                .as("%s %s", form, r.getBody())
                .isTrue();
        if (!form.equals("transfer") && !form.equals("purchase")) {
            // Move stock and Buy stock may first be refused for stock that had not come in by then; either way nothing
            // is written.
            assertThat(r.getBody().toString()).as(form).contains("period_closed");
        }
        assertThat(rows(form)).as(form).isEqualTo(before);
    }

    @ParameterizedTest
    @ValueSource(strings = {"banking", "withdrawal", "advance", "repayment", "transfer", "purchase"})
    void aDateWithNoReasonIsTheDayTheEntryWasMadeAsBefore(String form) {
        // An older phone sent the form's date and no reason: the date is not used.
        ResponseEntity<JsonNode> r = send(form, body(form, chosen, null), OWNER);
        assertThat(r.getStatusCode()).as("%s %s", form, r.getBody()).isEqualTo(HttpStatus.CREATED);
        assertThat(r.getBody().get(field(form)).asString()).as(form).isEqualTo(yesterday.toString());
        assertThat(journalDays(RetailTestSupport.id(r))).as(form).containsOnly(yesterday);
        assertThat(cb.auditPayloads("retail.entry.recorded_offline"))
                .as(form)
                .anySatisfy(p -> assertThat(p).contains(yesterday.toString()));
    }
}
