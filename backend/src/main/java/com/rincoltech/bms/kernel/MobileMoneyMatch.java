package com.rincoltech.bms.kernel;

import com.rincoltech.bms.kernel.MobileMoneyStatement.Payment;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Matches the payments read from a mobile money statement ({@link MobileMoneyStatement}) to what the business recorded
 * (issue #1147, ADR-175). Pure and deterministic: the same statement and records always give the same answer.
 *
 * <p>A pair is possible only when the amount is exactly equal and the record's day is within {@code dayWindow} days of the
 * payment's day (0 for a shop, whose sale is dated the day it is made); when both name a network, they must agree. Among the
 * possible pairs the strongest is taken first: the sender's number equal to the record's (+4), a word of the sender's name in
 * the record's name (+2), the same day (+1), within 30 minutes of the record's time (+1); then the nearer time, then the
 * statement line, then the record's reference. Each payment and each record is used once. The records are indexed by
 * amount, so a payment is compared only with the records of its own amount.
 *
 * <ol>
 *   <li>Records saved as mobile money are matched first: the payment is {@code matched}.</li>
 *   <li>A payment still unmatched that pairs with a record saved as cash (the caller lists only records it can correct) is
 *       {@code wrong_method}: the money may have come by mobile money and been saved as cash. The amount and the day are not
 *       enough here: the sender's number must equal the record's, or the record's time must be within 15 minutes of the
 *       payment's, since a shop that sells many items at one price would otherwise pair every payment with an arbitrary
 *       cash sale. A shared word of the name only ranks the pairs; it never lets a cash record pair on its own.</li>
 *   <li>Any other payment is {@code unmatched}; any mobile money record left is listed as not on the statement.</li>
 * </ol>
 */
public final class MobileMoneyMatch {

    public static final String MATCHED = "matched";
    public static final String WRONG_METHOD = "wrong_method";
    public static final String UNMATCHED = "unmatched";

    /** How near in time a cash record must be to a payment, when the number does not agree, to be a suspected wrong method. */
    static final int CASH_MINUTES = 15;

    /**
     * Something the business recorded.
     *
     * @param kind what the record is (the caller's word: {@code sale}, {@code loan_repayment} and so on)
     * @param method {@code mobile_money} or {@code cash}
     * @param network {@code mtn}, {@code airtel} or null when the record does not say
     * @param at when it was entered, in the business's zone, or null
     * @param phone the payer's E.164 number when the record has one
     * @param name the payer's name when the record has one
     */
    public record Candidate(
            String kind,
            UUID id,
            String ref,
            String method,
            String network,
            long amountMinor,
            LocalDate day,
            LocalDateTime at,
            String phone,
            String name) {}

    /** One statement payment and what it matched; {@code candidate} is null when unmatched. */
    public record Line(Payment payment, String status, Candidate candidate, List<String> reasons) {}

    public record Result(List<Line> lines, List<Candidate> notOnStatement) {}

    private record Pair(Payment p, Candidate c, int score, long minutes, List<String> reasons) {}

    private MobileMoneyMatch() {}

    public static Result match(List<Payment> payments, List<Candidate> candidates, int dayWindow) {
        Map<Payment, Line> done = new HashMap<>();
        Set<Candidate> used = new HashSet<>();
        assign(payments, candidates, "mobile_money", MATCHED, dayWindow, done, used);
        assign(payments, candidates, "cash", WRONG_METHOD, dayWindow, done, used);
        List<Line> lines = new ArrayList<>();
        List<Payment> ordered = new ArrayList<>(payments);
        ordered.sort(Comparator.comparing(Payment::paidAt).thenComparingInt(Payment::line));
        for (Payment p : ordered) {
            lines.add(done.getOrDefault(p, new Line(p, UNMATCHED, null, List.of())));
        }
        List<Candidate> left = candidates.stream()
                .filter(c -> "mobile_money".equals(c.method()) && !used.contains(c))
                .sorted(Comparator.comparing(Candidate::day).thenComparing(c -> c.ref() == null ? "" : c.ref()))
                .toList();
        return new Result(List.copyOf(lines), left);
    }

    private static void assign(
            List<Payment> payments,
            List<Candidate> candidates,
            String method,
            String status,
            int dayWindow,
            Map<Payment, Line> done,
            Set<Candidate> used) {
        // The records of this method by amount, so each payment is compared only with those of its own amount, never
        // with
        // every record of a busy two months.
        Map<Long, List<Candidate>> byAmount = new HashMap<>();
        for (Candidate c : candidates) {
            if (method.equals(c.method()) && !used.contains(c)) {
                byAmount.computeIfAbsent(c.amountMinor(), k -> new ArrayList<>())
                        .add(c);
            }
        }
        List<Pair> pairs = new ArrayList<>();
        for (Payment p : payments) {
            if (done.containsKey(p)) {
                continue;
            }
            for (Candidate c : byAmount.getOrDefault(p.amountMinor(), List.of())) {
                long days = Math.abs(ChronoUnit.DAYS.between(p.paidAt().toLocalDate(), c.day()));
                if (days > dayWindow) {
                    continue;
                }
                if (p.provider() != null && c.network() != null && !p.provider().equals(c.network())) {
                    continue;
                }
                List<String> reasons = new ArrayList<>();
                reasons.add("amount");
                int score = 0;
                if (p.senderPhone() != null && p.senderPhone().equals(c.phone())) {
                    score += 4;
                    reasons.add("phone");
                }
                if (sharesAWord(p.senderName(), c.name())) {
                    score += 2;
                    reasons.add("name");
                }
                if (days == 0) {
                    score += 1;
                    reasons.add("day");
                }
                long minutes = c.at() == null
                        ? Long.MAX_VALUE
                        : Math.abs(Duration.between(p.paidAt(), c.at()).toMinutes());
                if (minutes <= 30) {
                    score += 1;
                    reasons.add("time");
                }
                // A cash record needs more than the amount and the day: in a shop selling many items at one price, any
                // cash sale would do, and the owner would be sent to change a genuine cash sale. A shared word of the
                // name is never enough on its own (common names and words like "shop" repeat), so only the sender's
                // number or a time within CASH_MINUTES lets a cash record pair.
                if (WRONG_METHOD.equals(status) && !reasons.contains("phone") && minutes > CASH_MINUTES) {
                    continue;
                }
                pairs.add(new Pair(p, c, score, minutes, List.copyOf(reasons)));
            }
        }
        pairs.sort(Comparator.comparingInt(Pair::score)
                .reversed()
                .thenComparingLong(Pair::minutes)
                .thenComparingInt(x -> x.p().line())
                .thenComparing(x -> x.c().ref() == null ? "" : x.c().ref())
                .thenComparing(x -> x.c().id()));
        for (Pair x : pairs) {
            if (done.containsKey(x.p()) || used.contains(x.c())) {
                continue;
            }
            done.put(x.p(), new Line(x.p(), status, x.c(), x.reasons()));
            used.add(x.c());
        }
    }

    /** True when a word of three letters or more of the sender's name is a word of the record's name, any case. */
    static boolean sharesAWord(String a, String b) {
        if (a == null || b == null) {
            return false;
        }
        Set<String> words = new HashSet<>(words(a));
        return words(b).stream().anyMatch(words::contains);
    }

    private static List<String> words(String s) {
        return Arrays.stream(s.toLowerCase(Locale.ROOT).split("[^\\p{L}]+"))
                .filter(w -> w.length() >= 3)
                .toList();
    }

    /** Counts per status, in a fixed order, for a response. */
    public static Map<String, Integer> counts(Result r) {
        Map<String, Integer> out = new LinkedHashMap<>();
        out.put(MATCHED, 0);
        out.put(WRONG_METHOD, 0);
        out.put(UNMATCHED, 0);
        r.lines().forEach(l -> out.merge(l.status(), 1, Integer::sum));
        return out;
    }
}
