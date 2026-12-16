package com.rincoltech.bms.lending.insights;

import static org.assertj.core.api.Assertions.assertThat;

import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.lending.loans.LoanFixtures;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import tools.jackson.databind.JsonNode;

/**
 * Issue #1147, the comment of 17 Dec 2026 (ADR-175, FR-SAV-08): {@code POST /lending/momo-match} matches a pasted mobile
 * money statement to a lender's savings deposits (and loan repayments, read by the same route), by the member's phone and
 * the exact amount: a mobile money deposit is matched, a cash deposit of the same amount is a suspected wrong method, and
 * the rest is unmatched. Without {@code lending.savings.read} no deposit is offered. Fabricated names, phones and amounts.
 */
class LendingMomoMatchIT extends LoanFixtures {

    static final String ACCOUNTS = "/api/v1/lending/savings-accounts";
    static final String PHONE = "+256700000611";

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
        String account = account();
        String momo = deposit(account, 50_000, "mtn_momo");
        String cash = deposit(account, 20_000, "cash");
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        String text = String.join(
                "\n\n",
                sms(today, 50_000, "TEST SAVER 61 (256700000611)", "50000000601"),
                sms(today, 20_000, "TEST SAVER 61 (256700000611)", "50000000602"),
                sms(today, 70_000, "TEST STRANGER 01 (256700000612)", "50000000603"));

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
        LocalDate today = LocalDate.now(BusinessClock.DEFAULT_ZONE);
        String text = sms(today, 50_000, "TEST SAVER 61 (256700000611)", "50000000701");

        JsonNode loansOnly = match(text, "lending.loans.read").getBody();
        assertThat(statuses(loansOnly.get("lines"))).containsExactly("unmatched");
        assertThat(match(text, "lending.savings.read").getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }
}
