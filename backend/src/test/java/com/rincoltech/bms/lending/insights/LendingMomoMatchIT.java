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
        assertThat(matched.get("record").get("branch_id").asString())
                .isEqualTo(t.headOffice().toString());
        assertThat(matched.get("has_time").asBoolean()).isTrue();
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
    void frSav09_aLineWithADateOnlySaysItHasNoTimeEvenWithATransactionId() {
        String csv = "Transaction ID,Date,Amount\n50000000611," + TODAY + ",70000\n";

        JsonNode line =
                match(csv, permissionsOf("cashier")).getBody().get("lines").get(0);

        assertThat(line.get("transaction_id").asString()).isEqualTo("50000000611");
        assertThat(line.get("has_time").asBoolean()).isFalse();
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

    // JUSTIFICATION-A3: the third PR 1175 review asked for an IT over the loan repayment query and its branch filter.
    /** Applied, appraised, approved and disbursed in cash ten days ago in the head office: 1,000,000 for one month. */
    String activeLoan(String memberName, String phone) {
        String member = member(memberName, phone, t.headOffice(), true);
        ResponseEntity<JsonNode> created = apply(member, product("MOMO", false, false), 1_000_000, 1);
        assertThat(created.getStatusCode()).as("%s", created.getBody()).isEqualTo(HttpStatus.CREATED);
        String loan = created.getBody().get("id").asString();
        UUID manager = UUID.randomUUID();
        assertThat(asOfficer(HttpMethod.POST, LOANS + "/" + loan + "/submit", "\"1\"", null)
                        .getStatusCode())
                .isEqualTo(HttpStatus.OK);
        assertThat(send(
                                HttpMethod.POST,
                                LOANS + "/" + loan + "/appraisals",
                                as(UUID.randomUUID(), officerPerms, "*", "\"2\""),
                                Map.of("declared_monthly_income_minor", 2_400_000))
                        .getStatusCode())
                .isEqualTo(HttpStatus.CREATED);
        ResponseEntity<JsonNode> decided = send(
                HttpMethod.POST,
                LOANS + "/" + loan + "/decision",
                as(manager, managerPerms, "*", "\"3\""),
                Map.of("decision", "approve"));
        assertThat(decided.getBody().get("status").asString()).isEqualTo("approved");
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("disbursement_date", TODAY.minusDays(10).toString());
        body.put("payment_method_key", "cash");
        ResponseEntity<JsonNode> r = send(
                HttpMethod.POST, LOANS + "/" + loan + "/disbursements", cashier("test-" + UUID.randomUUID()), body);
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.ACCEPTED);
        ResponseEntity<JsonNode> approved = send(
                HttpMethod.POST,
                "/api/v1/approvals/" + r.getBody().get("approval_request_id").asString() + "/approve",
                as(manager, managerPerms, "*", null),
                Map.of("note", "Checked"));
        assertThat(approved.getStatusCode()).as("%s", approved.getBody()).isEqualTo(HttpStatus.OK);
        return loan;
    }

    String cashRepayment(String loan, long amount) {
        ResponseEntity<JsonNode> r = send(
                HttpMethod.POST,
                LOANS + "/" + loan + "/repayments",
                cashier("test-" + UUID.randomUUID()),
                Map.of("amount_minor", amount, "value_date", TODAY.toString(), "payment_method_key", "cash"));
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.CREATED);
        return r.getBody().get("transaction").get("id").asString();
    }

    @Test
    void frSav08_aCashRepaymentIsOfferedOnlyWhereLoansReadCoversItsBranch() {
        String loan = activeLoan("Test Borrower 62", "+256700000621");
        String repayment = cashRepayment(loan, 30_000);
        String text = sms(TODAY, 30_000, "TEST BORROWER 62 (256700000621)", "50000001001");
        HttpHeaders headOffice = as(cashier, "lending.loans.read", "*", null);
        headOffice.add("X-Dev-Scopes", "lending.loans.read=" + t.headOffice());
        HttpHeaders secondBranch = as(cashier, "lending.loans.read", "*", null);
        secondBranch.add("X-Dev-Scopes", "lending.loans.read=" + t.secondBranch());

        ResponseEntity<JsonNode> r =
                send(HttpMethod.POST, "/api/v1/lending/momo-match", headOffice, Map.of("text", text));

        // The repayment's own branch: a cash repayment from the member's number is a suspected wrong method.
        assertThat(r.getStatusCode()).as("%s", r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(statuses(r.getBody().get("lines"))).containsExactly("wrong_method");
        JsonNode record = r.getBody().get("lines").get(0).get("record");
        assertThat(record.get("kind").asString()).isEqualTo("loan_repayment");
        assertThat(record.get("id").asString()).isEqualTo(repayment);
        assertThat(record.get("parent_id").asString()).isEqualTo(loan);
        assertThat(record.get("branch_id").asString()).isEqualTo(t.headOffice().toString());
        assertThat(record.get("payment_method_key").asString()).isEqualTo("cash");
        assertThat(record.get("member_name").asString()).isEqualTo("Test Borrower 62");
        // Loans read in another branch only: the repayment is never offered.
        ResponseEntity<JsonNode> other =
                send(HttpMethod.POST, "/api/v1/lending/momo-match", secondBranch, Map.of("text", text));
        assertThat(other.getStatusCode()).as("%s", other.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(statuses(other.getBody().get("lines"))).containsExactly("unmatched");
        assertThat(other.getBody().get("not_on_statement")).isEmpty();
        assertThat(other.getBody().toString()).doesNotContain("Test Borrower 62");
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
