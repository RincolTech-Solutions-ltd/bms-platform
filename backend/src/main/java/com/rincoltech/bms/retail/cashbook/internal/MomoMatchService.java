package com.rincoltech.bms.retail.cashbook.internal;

import com.rincoltech.bms.core.tenancy.CurrentTenant;
import com.rincoltech.bms.kernel.ApiException;
import com.rincoltech.bms.kernel.Masking;
import com.rincoltech.bms.kernel.MobileMoneyMatch;
import com.rincoltech.bms.kernel.MobileMoneyMatch.Candidate;
import com.rincoltech.bms.kernel.MobileMoneyStatement;
import com.rincoltech.bms.kernel.MobileMoneyStatement.Payment;
import com.rincoltech.bms.kernel.PhoneNumbers;
import com.rincoltech.bms.retail.sales.CashSales;
import com.rincoltech.bms.retail.stock.RetailBranchContext;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Matches a pasted MTN MoMo or Airtel Money statement to a shop's money (issue #1147, ADR-175): read by
 * {@link MobileMoneyStatement}, matched by {@link MobileMoneyMatch} on the same day only (a sale is dated the day it is
 * made) against the shop's mobile money and cash sales and its mobile money payments on credit sales and on account (the
 * sales port reads no cash payment, which could never be offered). Only a cash sale
 * can be a suspected wrong method, since Edit this sale (ADR-044 decision 7) corrects its way of paying: the service keeps
 * only mobile money records and cash sales of what the port reads, so a cash payment the port might read later is never
 * offered. Nothing is stored:
 * the statement, the names and the numbers in it live only in this request, and the sender's number leaves masked.
 */
@Service
class MomoMatchService {

    /** The longest stretch of days one statement may cover. */
    static final int MAX_DAYS = 62;

    private static final String MOBILE_MONEY = "mobile_money";
    private static final String CASH = "cash";
    private static final String SALE = "sale";

    private final CashSales sales;
    private final CashbookSupport support;
    private final RetailBranchContext branchContext;
    private final CurrentTenant tenant;

    MomoMatchService(
            CashSales sales, CashbookSupport support, RetailBranchContext branchContext, CurrentTenant tenant) {
        this.sales = sales;
        this.support = support;
        this.branchContext = branchContext;
        this.tenant = tenant;
    }

    @Transactional(readOnly = true)
    CashbookApi.MomoMatch match(UUID branchId, String text) {
        UUID branch = branchContext.resolve(CashbookSupport.READ, branchId);
        String currency = support.currency();
        MobileMoneyStatement.Read read = MobileMoneyStatement.read(
                text, MobileMoneyStatement.exponentOf(currency), support.businessDate(null, "date"));
        List<CashbookApi.MomoSkipped> skipped = read.skipped().stream()
                .map(s -> new CashbookApi.MomoSkipped(s.line(), s.reason()))
                .toList();
        if (read.payments().isEmpty()) {
            return new CashbookApi.MomoMatch(
                    branch, currency, read.format(), null, null, 0, 0, 0, List.of(), List.of(), skipped);
        }
        LocalDate from = read.payments().stream()
                .map(p -> p.paidAt().toLocalDate())
                .min(Comparator.naturalOrder())
                .orElseThrow();
        LocalDate to = read.payments().stream()
                .map(p -> p.paidAt().toLocalDate())
                .max(Comparator.naturalOrder())
                .orElseThrow();
        if (ChronoUnit.DAYS.between(from, to) >= MAX_DAYS) {
            throw new ApiException(
                    HttpStatus.UNPROCESSABLE_ENTITY,
                    "statement_too_long",
                    "Statement not read",
                    "The statement covers more than " + MAX_DAYS + " days; paste up to two months at a time.");
        }
        ZoneId zone = tenant.profile().timezone();
        // Only mobile money records, and cash sales: whatever else the port may read (a cash payment on a credit sale
        // or on
        // account) can never be edited to mobile money, so it is never offered as a wrong method.
        List<CashSales.Received> received = sales.receivedBetween(branch, from, to).stream()
                .filter(r -> MOBILE_MONEY.equals(r.method()) || (SALE.equals(r.kind()) && CASH.equals(r.method())))
                .toList();
        Map<UUID, UUID> saleOf = new HashMap<>();
        received.forEach(r -> saleOf.put(r.id(), r.saleId()));
        List<Candidate> candidates = received.stream()
                .map(r -> new Candidate(
                        r.kind(),
                        r.id(),
                        r.ref(),
                        r.method(),
                        null,
                        r.amountMinor(),
                        r.day(),
                        LocalDateTime.ofInstant(r.enteredAt(), zone),
                        PhoneNumbers.normaliseUganda(r.contact()).orElse(null),
                        r.name()))
                .toList();
        MobileMoneyMatch.Result result = MobileMoneyMatch.match(read.payments(), candidates, 0);
        var counts = MobileMoneyMatch.counts(result);
        return new CashbookApi.MomoMatch(
                branch,
                currency,
                read.format(),
                from,
                to,
                counts.get(MobileMoneyMatch.MATCHED),
                counts.get(MobileMoneyMatch.WRONG_METHOD),
                counts.get(MobileMoneyMatch.UNMATCHED),
                result.lines().stream().map(l -> line(l, saleOf)).toList(),
                result.notOnStatement().stream().map(c -> record(c, saleOf)).toList(),
                skipped);
    }

    private static CashbookApi.MomoLine line(MobileMoneyMatch.Line l, Map<UUID, UUID> saleOf) {
        Payment p = l.payment();
        return new CashbookApi.MomoLine(
                p.line(),
                p.provider(),
                p.transactionId(),
                p.amountMinor(),
                p.paidAt(),
                p.hasTime(),
                p.senderName(),
                p.senderPhone() == null ? null : Masking.lastFour(p.senderPhone()),
                l.status(),
                l.candidate() == null ? null : record(l.candidate(), saleOf),
                l.reasons(),
                p.possibleDuplicate());
    }

    private static CashbookApi.MomoRecord record(Candidate c, Map<UUID, UUID> saleOf) {
        return new CashbookApi.MomoRecord(
                c.kind(), c.id(), saleOf.get(c.id()), c.ref(), c.method(), c.amountMinor(), c.day());
    }
}
