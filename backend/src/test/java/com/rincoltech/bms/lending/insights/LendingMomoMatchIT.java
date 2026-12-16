package com.rincoltech.bms.lending.insights;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.TestDatabase;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.lending.loans.LoanFixtures;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1147, the comment of 17 Dec 2026 (ADR-175, FR-SAV-08), on a fixed clock, 15 Dec 2026 at 09:00 in Kampala:
 * {@code POST /lending/momo-match} matches a pasted mobile money statement to a lender's savings deposits (and loan
 * repayments, read by the same route), by the member's phone and the exact amount: a mobile money deposit is matched, a cash
 * deposit of the same amount from the same number is a suspected wrong method, and the rest is unmatched. Without
 * {@code lending.savings.read} in the branch asked for, no deposit is offered, and another business never sees them.
 * Fabricated names, phones and amounts.
 */
@Import(LendingMomoMatchIT.FixedClock.class)
class LendingMomoMatchIT extends LoanFixtures {

    /** 2026-12-15 09:00 in Kampala. */
    static final Instant NOW = Instant.parse("2026-12-15T06:00:00Z");

    static final LocalDate TODAY = LocalDate.of(2026, 12, 15);

    @TestConfiguration
    static class FixedClock {
        @Bean
        @Primary
        Clock fixedClock() {
            return Clock.fixed(NOW, ZoneOffset.UTC);
        }
    }

    static final String ACCOUNTS = "/api/v1/lending/savings-accounts";
    static final String PHONE = "+256700000611";

    @Autowired
    BusinessClock clock;

    final UUID cashier = UUID.randomUUID();

    HttpHeaders cashier(String key) {
        HttpHeaders h = as(cashier, permissionsOf("cashier"), "*", null);
        if (key != null) {
            h.add("Idempotency-Key", key);
        }
        return h;
    }

    String account() {
        Map<String, Object> terms = new LinkedHashMap<>();
        terms.put("name", "Test momo match");
        terms.put("interest_rate_bp", 0);
        terms.put("interest_calc", "none");
        terms.put("interest_posting", "monthly");
        String product = send(
                        HttpMethod.POST,
                        "/api/v1/lending/savings-products",
                        as(UUID.randomUUID(), adminPerms, "*", null),
                        Map.of("code", "MOMO", "terms", terms))
                .getBody()
                .get("id")
                .asString();
        String member = member("Test Saver 61", PHONE, t.headOffice(), true);
        return asOfficer(HttpMethod.POST, ACCOUNTS, null, Map.of("member_id", member, "product_id", product))
                .getBody()
                .get("id")
                .asString();
    }

    String deposit(String account, long amount, String method) {
        ResponseEntity<JsonNode> r = send(
                HttpMethod.POST,
                ACCOUNTS + "/" + account + "/deposits",
                cashier("test-" + UUID.randomUUID()),
                Map.of("amount_minor", amount, "payment_method_key", method));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return r.getBody().get("transaction").get("id").asString();
    }

    ResponseEntity<JsonNode> match(String text, String perms) {
        return send(HttpMethod.POST, "/api/v1/lending/momo-match", as(cashier, perms, "*", null), Map.of("text", text));
    }

    static String sms(LocalDate day, long amount, String from, String id) {
        return "Y'ello. You have received UGX " + String.format(java.util.Locale.ROOT, "%,d", amount) + " from " + from
                + " on " + day + " 09:00:00. Reason: savings. Financial Transaction Id: " + id + ".";
    }

    static List<String> statuses(JsonNode lines) {
        List<String> out = new ArrayList<>();
        lines.forEach(n -> out.add(n.get("status").asString()));
        return out;
    }

    @Test
    void frSav08_aStatementIsMatchedToSavingsDepositsByTheMembersPhoneAndAmount() {
        assertThat(clock.today(BusinessClock.DEFAULT_ZONE)).isEqualTo(TODAY);
        String account = account();
        String momo = deposit(account, 50_000, "mtn_momo");
        String cash = deposit(account, 20_000, "cash");
        String text = String.join(
                "\n\n",
                sms(TODAY, 50_000, "TEST SAVER 61 (256700000611)", "50000000601"),
                sms(TODAY, 20_000, "TEST SAVER 61 (256700000611)", "50000000602"),
                sms(TODAY, 70_000, "TEST STRANGER 01 (256700000612)", "50000000603"));

        ResponseEntity<JsonNode> r = match(text, permissionsOf("cashier"));

        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        JsonNode body = r.getBody();
        assertThat(statuses(body.get("lines"))).containsExactly("matched", "wrong_method", "unmatched");
        JsonNode matched = body.get("lines").get(0);
        assertThat(matched.get("record").get("kind").asString()).isEqualTo("savings_deposit");
        assertThat(matched.get("record").get("id").asString()).isEqualTo(momo);
        assertThat(matched.get("record").get("parent_id").asString()).isEqualTo(account);
        assertThat(matched.get("record").get("payment_method_key").asString()).isEqualTo("mtn_momo");
        assertThat(matched.get("record").get("member_name").asString()).isEqualTo("Test Saver 61");
        List<String> reasons = new ArrayList<>();
        matched.get("reasons").forEach(n -> reasons.add(n.asString()));
        assertThat(reasons).contains("amount", "phone", "name");
        assertThat(matched.get("sender_phone").asString()).endsWith("0611").doesNotContain("70000");
        assertThat(body.get("lines").get(1).get("record").get("id").asString()).isEqualTo(cash);
        assertThat(body.get("not_on_statement")).isEmpty();
    }

    @Test
    void frSav08_withoutSavingsReadNoDepositIsOfferedAndWithoutLoansReadTheRouteIsRefused() {
        String account = account();
        deposit(account, 50_000, "mtn_momo");
        String text = sms(TODAY, 50_000, "TEST SAVER 61 (256700000611)", "50000000701");

        JsonNode loansOnly = match(text, "lending.loans.read").getBody();
        assertThat(statuses(loansOnly.get("lines"))).containsExactly("unmatched");
        assertThat(match(text, "lending.savings.read").getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    // JUSTIFICATION-A3: the branch scope and cross-tenant checks the PR 1175 review asked for on this route.
    @Test
    void frSav08_savingsReadInAnotherBranchOnlyOffersNoDepositOfTheBranchAskedFor() {
        String account = account();
        deposit(account, 50_000, "mtn_momo");
        String text = sms(TODAY, 50_000, "TEST SAVER 61 (256700000611)", "50000000801");
        // Loans read in every branch, savings read in the second branch only; the deposit is in the head office.
        HttpHeaders h = as(cashier, "lending.loans.read,lending.savings.read", "*", null);
        h.add("X-Dev-Scopes", "lending.savings.read=" + t.secondBranch());
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("branch_id", t.headOffice());
        body.put("text", text);

        ResponseEntity<JsonNode> r = send(HttpMethod.POST, "/api/v1/lending/momo-match", h, body);

        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(statuses(r.getBody().get("lines"))).containsExactly("unmatched");
        assertThat(r.getBody().get("lines").get(0).has("record")).isFalse();
        assertThat(r.getBody().get("not_on_statement")).isEmpty();
        assertThat(r.getBody().toString()).doesNotContain("Test Saver 61");
    }

    @Test
    void frSav08_anotherBusinessNeverSeesTheseDepositsOrRepayments() {
        String account = account();
        deposit(account, 50_000, "mtn_momo");
        String text = sms(TODAY, 50_000, "TEST SAVER 61 (256700000611)", "50000000901");
        TestDatabase.Fixture other = TestDatabase.tenant("loans-momo-other", true);
        HttpHeaders h = as(cashier, permissionsOf("cashier"), "*", null);
        h.set("X-Tenant", other.slug());

        ResponseEntity<JsonNode> r = send(HttpMethod.POST, "/api/v1/lending/momo-match", h, Map.of("text", text));

        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(statuses(r.getBody().get("lines"))).containsExactly("unmatched");
        assertThat(r.getBody().get("not_on_statement")).isEmpty();
        assertThat(r.getBody().toString()).doesNotContain("Test Saver 61");
    }
}
