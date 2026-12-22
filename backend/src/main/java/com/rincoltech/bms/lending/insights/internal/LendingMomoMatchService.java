package com.rincoltech.bms.lending.insights.internal;

import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.BusinessClock;
import com.rincoltech.bms.kernel.CurrentPrincipal;
import com.rincoltech.bms.kernel.Masking;
import com.rincoltech.bms.kernel.MobileMoneyMatch;
import com.rincoltech.bms.kernel.MobileMoneyMatch.Candidate;
import com.rincoltech.bms.kernel.MobileMoneyStatement;
import com.rincoltech.bms.kernel.MobileMoneyStatement.Payment;
import com.rincoltech.bms.kernel.Principal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Matches a pasted MTN MoMo or Airtel Money statement to a lender's loan repayments and savings deposits (issue #1147, the
 * comment of 17 Dec 2026; ADR-175). Part of the insights read model, which already reads the loan and savings tables
 * across modules: it changes nothing. The repayments come only from the branches where the caller holds
 * {@code lending.loans.read}, the deposits only from those where they hold {@code lending.savings.read}. A record's day may be
 * one day either side of the payment's, since a repayment is often taken the morning after the money came in. A cash
 * repayment or deposit of the same amount whose member's number agrees too, or whose time is within 15 minutes, is a
 * suspected wrong method (a shared word of the name alone never is); it is corrected by its reversal and a new record
 * (the reversal's maker-checker, ADR-026), never here. Nothing is stored and the sender's number leaves masked.
 */
@Service
class LendingMomoMatchService {

    static final int MAX_DAYS = 62;
    static final int DAY_WINDOW = 1;

    private final JdbcClient jdbc;
    private final CurrentTenant tenant;
    private final BusinessClock clock;

    LendingMomoMatchService(JdbcClient jdbc, CurrentTenant tenant, BusinessClock clock) {
        this.jdbc = jdbc;
        this.tenant = tenant;
        this.clock = clock;
    }

    /** What a candidate is, beyond the matcher's fields. */
    private record Extra(UUID parentId, UUID branchId, String memberNo, String memberName, String methodKey) {}

    @Transactional(readOnly = true)
    LendingMomoMatchController.Answer match(UUID branchId, String text) {
        Principal principal = CurrentPrincipal.require();
        List<UUID> asked = branchId == null ? List.of() : List.of(branchId);
        if (branchId != null && !principal.may("lending.loans.read", branchId)) {
            throw ApiException.notFound();
        }
        String currency = tenant.profile().currency();
        ZoneId zone = tenant.profile().timezone();
        MobileMoneyStatement.Read read =
                MobileMoneyStatement.read(text, MobileMoneyStatement.exponentOf(currency), clock.today(zone));
        List<LendingMomoMatchController.Skipped> skipped = read.skipped().stream()
                .map(s -> new LendingMomoMatchController.Skipped(s.line(), s.reason()))
                .toList();
        if (read.payments().isEmpty()) {
            return new LendingMomoMatchController.Answer(
                    currency, read.format(), null, null, 0, 0, 0, List.of(), List.of(), skipped);
        }
        LocalDate first = read.payments().stream()
                .map(p -> p.paidAt().toLocalDate())
                .min(Comparator.naturalOrder())
                .orElseThrow();
        LocalDate last = read.payments().stream()
                .map(p -> p.paidAt().toLocalDate())
                .max(Comparator.naturalOrder())
                .orElseThrow();
        if (ChronoUnit.DAYS.between(first, last) >= MAX_DAYS) {
            throw new ApiException(
                    HttpStatus.UNPROCESSABLE_ENTITY,
                    "statement_too_long",
                    "Statement not read",
                    "The statement covers more than " + MAX_DAYS + " days; paste up to two months at a time.");
        }
        LocalDate from = first.minusDays(DAY_WINDOW);
        LocalDate to = last.plusDays(DAY_WINDOW);
        Map<UUID, Extra> extras = new HashMap<>();
        List<Candidate> candidates = new ArrayList<>();
        List<UUID> loanBranches = principal.branchFilter("lending.loans.read", asked);
        if (loanBranches == null || !loanBranches.isEmpty()) {
            candidates.addAll(read("""
                    SELECT 'loan_repayment' AS kind, t.id, t.loan_id AS parent_id, l.branch_id AS parent_branch_id,
                           coalesce(t.receipt_no, l.loan_no) AS ref,
                           t.payment_method_key AS method_key, t.amount_minor, t.value_date AS day, t.created_at,
                           m.phone_e164, m.full_name, m.member_no
                      FROM lending_loan_transactions t
                      JOIN lending_loans l ON l.id = t.loan_id
                      JOIN lending_members m ON m.id = l.member_id
                     WHERE t.txn_type = 'repayment' AND NOT t.is_historic AND t.value_date BETWEEN :from AND :to
                       AND t.payment_method_key IN ('cash', 'mtn_momo', 'airtel_money')
                       AND NOT EXISTS (SELECT 1 FROM lending_loan_transactions r WHERE r.reverses_txn_id = t.id)
                    """, loanBranches, from, to, zone, extras));
        }
        List<UUID> savingsBranches = principal.branchFilter("lending.savings.read", asked);
        if (savingsBranches == null || !savingsBranches.isEmpty()) {
            candidates.addAll(read("""
                    SELECT 'savings_deposit' AS kind, t.id, t.account_id AS parent_id, a.branch_id AS parent_branch_id,
                           coalesce(t.receipt_no, a.account_no) AS ref,
                           t.payment_method_key AS method_key, t.amount_minor, t.value_date AS day, t.created_at,
                           m.phone_e164, m.full_name, m.member_no
                      FROM lending_savings_transactions t
                      JOIN lending_savings_accounts a ON a.id = t.account_id
                      JOIN lending_members m ON m.id = a.member_id
                     WHERE t.txn_type = 'deposit' AND t.source IS DISTINCT FROM 'import' AND t.value_date BETWEEN :from AND :to
                       AND t.payment_method_key IN ('cash', 'mtn_momo', 'airtel_money')
                       AND NOT EXISTS (SELECT 1 FROM lending_savings_transactions r WHERE r.reverses_txn_id = t.id)
                    """, savingsBranches, from, to, zone, extras));
        }
        MobileMoneyMatch.Result result = MobileMoneyMatch.match(read.payments(), candidates, DAY_WINDOW);
        var counts = MobileMoneyMatch.counts(result);
        return new LendingMomoMatchController.Answer(
                currency,
                read.format(),
                first,
                last,
                counts.get(MobileMoneyMatch.MATCHED),
                counts.get(MobileMoneyMatch.WRONG_METHOD),
                counts.get(MobileMoneyMatch.UNMATCHED),
                result.lines().stream().map(l -> line(l, extras)).toList(),
                result.notOnStatement().stream().map(c -> record(c, extras)).toList(),
                skipped);
    }

    private List<Candidate> read(
            String sql, List<UUID> branches, LocalDate from, LocalDate to, ZoneId zone, Map<UUID, Extra> extras) {
        String scoped = branches == null ? sql : sql + " AND t.branch_id IN (:branches)";
        var q = jdbc.sql(scoped + " ORDER BY t.value_date, t.id")
                .param("from", java.sql.Date.valueOf(from))
                .param("to", java.sql.Date.valueOf(to));
        if (branches != null) {
            q = q.param("branches", branches);
        }
        return q.query((rs, n) -> {
                    UUID id = rs.getObject("id", UUID.class);
                    String key = rs.getString("method_key");
                    extras.put(
                            id,
                            new Extra(
                                    rs.getObject("parent_id", UUID.class),
                                    rs.getObject("parent_branch_id", UUID.class),
                                    rs.getString("member_no"),
                                    rs.getString("full_name"),
                                    key));
                    return new Candidate(
                            rs.getString("kind"),
                            id,
                            rs.getString("ref"),
                            "cash".equals(key) ? "cash" : "mobile_money",
                            switch (key) {
                                case "mtn_momo" -> "mtn";
                                case "airtel_money" -> "airtel";
                                default -> null;
                            },
                            rs.getLong("amount_minor"),
                            rs.getObject("day", LocalDate.class),
                            LocalDateTime.ofInstant(
                                    rs.getTimestamp("created_at").toInstant(), zone),
                            rs.getString("phone_e164"),
                            rs.getString("full_name"));
                })
                .list();
    }

    private static LendingMomoMatchController.Line line(MobileMoneyMatch.Line l, Map<UUID, Extra> extras) {
        Payment p = l.payment();
        return new LendingMomoMatchController.Line(
                p.line(),
                p.provider(),
                p.transactionId(),
                p.amountMinor(),
                p.paidAt(),
                p.hasTime(),
                p.senderName(),
                p.senderPhone() == null ? null : Masking.lastFour(p.senderPhone()),
                l.status(),
                l.candidate() == null ? null : record(l.candidate(), extras),
                l.reasons(),
                p.possibleDuplicate());
    }

    private static LendingMomoMatchController.MatchedRecord record(Candidate c, Map<UUID, Extra> extras) {
        Extra x = extras.get(c.id());
        return new LendingMomoMatchController.MatchedRecord(
                c.kind(),
                c.id(),
                x.parentId(),
                x.branchId(),
                c.ref(),
                x.methodKey(),
                c.amountMinor(),
                c.day(),
                x.memberNo(),
                x.memberName());
    }
}
