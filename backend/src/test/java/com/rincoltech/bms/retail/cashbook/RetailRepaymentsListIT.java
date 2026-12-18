package com.rincoltech.bms.retail.cashbook;

import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.ALL;
import static com.rincoltech.bms.retail.cashbook.CashbookTestSupport.daysAgo;
import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.IntegrationTest;
import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.retail.RetailTestSupport;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1277 (AppSheet parity gap 8, FR-RET-26): every repayment of the advances in one list, dated by the day it was paid,
 * each with its advance's number and the person who repaid, voided ones listed and marked; filtered by person and by days.
 * All names and amounts are fabricated.
 */
class RetailRepaymentsListIT extends IntegrationTest {

    @Autowired
    TestRestTemplate http;

    TestDatabase.Fixture t;
    CashbookTestSupport cb;
    UUID hq;
    UUID owner;
    UUID staff;

    @BeforeEach
    void setUp() {
        t = TestDatabase.tenant("cb-repays", false, true);
        cb = new CashbookTestSupport(http, t);
        hq = t.headOffice();
        owner = cb.party("Test Owner 01", "owner");
        staff = cb.party("Test Staff 01", "staff");
    }

    UUID advance(long principal, UUID party) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", hq);
        b.put("business_date", daysAgo(5).toString());
        b.put("party_id", party);
        b.put("principal_minor", principal);
        return RetailTestSupport.id(cb.post("/advances", b, ALL));
    }

    UUID repay(UUID advance, long amount, String method, LocalDate on) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("branch_id", hq);
        b.put("amount_minor", amount);
        b.put("method", method);
        b.put("paid_on", on.toString());
        ResponseEntity<JsonNode> r = cb.post("/advances/" + advance + "/repayments", b, ALL);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        return RetailTestSupport.id(r);
    }

    List<JsonNode> listed(String query) {
        ResponseEntity<JsonNode> r = cb.get("/repayments" + query, ALL);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.OK);
        List<JsonNode> out = new ArrayList<>();
        r.getBody().get("items").forEach(out::add);
        return out;
    }

    @Test
    void listsEveryRepaymentWithItsAdvanceAndWhoRepaid() {
        UUID toOwner = advance(50_000, owner);
        UUID toStaff = advance(30_000, staff);
        UUID first = repay(toOwner, 4_000, "cash", daysAgo(3));
        repay(toStaff, 5_000, "bank", daysAgo(2));
        UUID last = repay(toOwner, 1_000, "mobile_money", daysAgo(1));

        List<JsonNode> all = listed("");
        assertThat(all).hasSize(3);
        // Newest entered first.
        assertThat(all.getFirst().get("id").asString()).isEqualTo(last.toString());
        JsonNode one = all.stream()
                .filter(r -> r.get("id").asString().equals(first.toString()))
                .findFirst()
                .orElseThrow();
        assertThat(one.get("advance_id").asString()).isEqualTo(toOwner.toString());
        assertThat(one.get("advance_no").asString()).isNotBlank();
        assertThat(one.get("party_id").asString()).isEqualTo(owner.toString());
        assertThat(one.get("party_name").asString()).isEqualTo("Test Owner 01");
        assertThat(one.get("amount_minor").asLong()).isEqualTo(4_000);
        assertThat(one.get("method").asString()).isEqualTo("cash");
        assertThat(one.get("paid_on").asString()).isEqualTo(daysAgo(3).toString());
        assertThat(one.get("by_name").isMissingNode()).isFalse();
    }

    @Test
    void filtersByWhoRepaidAndByTheDayItWasPaid() {
        UUID toOwner = advance(50_000, owner);
        UUID toStaff = advance(30_000, staff);
        repay(toOwner, 4_000, "cash", daysAgo(3));
        repay(toStaff, 5_000, "cash", daysAgo(2));

        assertThat(listed("?party_id=" + staff))
                .extracting(r -> r.get("party_name").asString())
                .containsExactly("Test Staff 01");
        assertThat(listed("?from=" + daysAgo(2) + "&to=" + daysAgo(2)))
                .extracting(r -> r.get("amount_minor").asLong())
                .containsExactly(5_000L);
        assertThat(listed("?from=" + daysAgo(0))).isEmpty();
    }

    @Test
    void listsAVoidedRepaymentMarked() {
        UUID toOwner = advance(50_000, owner);
        UUID repayment = repay(toOwner, 4_000, "cash", daysAgo(1));
        assertThat(cb.voidIt("/advances/" + toOwner + "/repayments/" + repayment, "Typed twice", ALL)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);

        List<JsonNode> all = listed("");
        assertThat(all).hasSize(1);
        assertThat(all.getFirst().get("voided").asBoolean()).isTrue();
        assertThat(all.getFirst().get("void_reason").asString()).isEqualTo("Typed twice");
    }

    @Test
    void needsTheCashBook() {
        assertThat(cb.get("/repayments", "retail.sale.read").getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }
}
