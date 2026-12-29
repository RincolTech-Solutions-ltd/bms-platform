package com.rincoltech.bms.retail.sales.internal;

import com.rincoltech.bms.kernel.Money;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.Locale;
import java.util.UUID;

/**
 * The credit collector's fixed rules (issue #1151, ADR-179, FR-RET-126), pure so each is tested alone: who to chase first,
 * when a reminder may be sent, whether a promise was kept, and the reminder's words. The words are written here from the
 * buyer's real balance and last purchase; no model writes them (ADR-179 decision 1).
 */
final class CollectorRules {

    /** At most one reminder to a buyer in this many days (ADR-179 decision 3). */
    static final int REMIND_GAP_DAYS = 3;

    /** No reminder before this time of the business's day (ADR-179 decision 3). */
    static final LocalTime QUIET_UNTIL = LocalTime.of(8, 0);

    /** No reminder from this time of the business's day. */
    static final LocalTime QUIET_FROM = LocalTime.of(20, 0);

    /** A promise is for today or a day at most this far ahead. */
    static final int PROMISE_MAX_DAYS = 60;

    static final String OK = "ok";
    static final String NOTHING_OWED = "nothing_owed";
    static final String NO_PHONE = "no_phone";
    static final String STOPPED = "stopped";
    static final String NUMBER_CHANGED = "number_changed";
    static final String NOT_AGREED = "not_agreed";
    static final String TOO_SOON = "too_soon";
    static final String QUIET_HOURS = "quiet_hours";

    static final String AGREED = "agreed";
    static final String NOT_ASKED = "not_asked";

    static final String WAITING = "waiting";
    static final String DUE_TODAY = "due_today";
    static final String KEPT = "kept";
    static final String BROKEN = "broken";

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH);
    private static final DateTimeFormatter WEEKDAY = DateTimeFormatter.ofPattern("EEE d MMM yyyy", Locale.ENGLISH);

    private CollectorRules() {}

    /**
     * The digits a number is known by, so {@code 0700 000 001}, {@code +256 700 000001} and {@code 256700000001} are one
     * number: separators dropped, a leading {@code 00} read as {@code +}, and a Uganda number written with its national
     * {@code 0} given its {@code 256}. Empty when there are no digits.
     */
    static String digits(String contact) {
        if (contact == null) {
            return "";
        }
        String d = contact.replaceAll("[^0-9]", "");
        if (contact.trim().startsWith("00") && d.startsWith("00")) {
            d = d.substring(2);
        }
        if (d.length() == 10 && d.startsWith("0")) {
            d = "256" + d.substring(1);
        }
        return d;
    }

    /** SHA-256 in hex of {@link #digits}: the number a yes was given for, without keeping the number. */
    static String contactHash(String contact) {
        try {
            byte[] hash =
                    MessageDigest.getInstance("SHA-256").digest(digits(contact).getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(hash);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is missing", e);
        }
    }

    /**
     * What the buyer said about reminders, as the screen shows it: {@code agreed} for a yes on the number the buyer has now,
     * {@code number_changed} for a yes on another number, {@code stopped} for a stop, {@code not_asked} for nothing recorded.
     */
    static String consent(String status, String agreedHash, String contact) {
        if (status == null) {
            return NOT_ASKED;
        }
        if (STOPPED.equals(status)) {
            return STOPPED;
        }
        return agreedHash != null && agreedHash.equals(contactHash(contact)) ? AGREED : NUMBER_CHANGED;
    }

    /** The day a buyer last reminded on {@code lastSent} may be reminded again. */
    static LocalDate nextRemindOn(LocalDate lastSent) {
        return lastSent == null ? null : lastSent.plusDays(REMIND_GAP_DAYS);
    }

    /** True outside 08:00 to 20:00 of the business's day. */
    static boolean quiet(LocalTime now) {
        return now.isBefore(QUIET_UNTIL) || !now.isBefore(QUIET_FROM);
    }

    /**
     * Whether a reminder may go now ({@link #OK}) or the first reason it may not, in this order: nothing is owed, no number,
     * the buyer said stop, the yes was for another number, no yes recorded, reminded fewer than three days ago, outside
     * 08:00 to 20:00.
     */
    static String remind(
            long owedMinor, String contact, String consent, LocalDate lastSent, LocalDate today, LocalTime now) {
        if (owedMinor <= 0) {
            return NOTHING_OWED;
        }
        if (digits(contact).length() < 8) {
            return NO_PHONE;
        }
        if (!AGREED.equals(consent)) {
            return switch (consent) {
                case STOPPED -> STOPPED;
                case NUMBER_CHANGED -> NUMBER_CHANGED;
                default -> NOT_AGREED;
            };
        }
        LocalDate next = nextRemindOn(lastSent);
        if (next != null && today.isBefore(next)) {
            return TOO_SOON;
        }
        return quiet(now) ? QUIET_HOURS : OK;
    }

    /**
     * A promise's state: {@code kept} once the payments made since it was recorded, up to its day, reach its amount;
     * otherwise {@code waiting} before its day, {@code due_today} on it and {@code broken} after it.
     */
    static String promiseState(LocalDate promisedOn, long amountMinor, long paidMinor, LocalDate today) {
        if (paidMinor >= amountMinor) {
            return KEPT;
        }
        if (today.isBefore(promisedOn)) {
            return WAITING;
        }
        return today.isEqual(promisedOn) ? DUE_TODAY : BROKEN;
    }

    /**
     * Who owes most and longest (ADR-179 decision 6): the amount owed times the days since the oldest unpaid credit sale,
     * so a large old debt comes before a large new one and before a small old one. Saturates instead of overflowing.
     */
    static long weight(long owedMinor, int daysOwing) {
        long days = Math.max(1, daysOwing);
        try {
            return Math.multiplyExact(owedMinor, days);
        } catch (ArithmeticException e) {
            return Long.MAX_VALUE;
        }
    }

    /** A buyer to rank: their id, name, what they owe and for how many days. */
    record Ranked(UUID customerId, String name, long owedMinor, int daysOwing) {}

    /** Heaviest first; then the larger amount, then the name A to Z, then the id, so the order never changes by chance. */
    static final Comparator<Ranked> FIRST_TO_CHASE = Comparator.comparingLong(
                    (Ranked r) -> weight(r.owedMinor(), r.daysOwing()))
            .reversed()
            .thenComparing(Comparator.comparingLong(Ranked::owedMinor).reversed())
            .thenComparing(Ranked::name, String.CASE_INSENSITIVE_ORDER)
            .thenComparing(Ranked::customerId);

    /** A live promise as the reminder names it. */
    record PromiseFacts(LocalDate promisedOn, long amountMinor, String state) {}

    /**
     * Everything a reminder may say, all from the records: the buyer's name as recorded, the business's display name, the
     * balance, the day of the last credit purchase, the due date of the oldest sale past due (null when none is), and the
     * buyer's live promise (null when none).
     */
    record Facts(
            String buyerName,
            String business,
            long owedMinor,
            String currency,
            LocalDate lastPurchaseOn,
            LocalDate oldestDueOn,
            PromiseFacts promise) {}

    /**
     * The reminder's words (ADR-179 decision 1): short, polite, plain English, each figure from {@code facts}, and the way
     * to stop at the end, always. The owner may change the words before sending; the app keeps no copy of them.
     */
    static String draft(Facts facts) {
        StringBuilder s = new StringBuilder();
        String business = facts.business() == null ? "" : facts.business().trim();
        s.append("Hello ").append(facts.buyerName().trim());
        s.append(business.isEmpty() ? "." : ", this is " + business + ".");
        PromiseFacts p = facts.promise();
        String owed = Money.display(facts.owedMinor(), facts.currency());
        s.append(" Your balance with us is ").append(owed);
        if (facts.lastPurchaseOn() != null) {
            s.append(", from your last purchase on ").append(DAY.format(facts.lastPurchaseOn()));
        }
        s.append('.');
        if (facts.oldestDueOn() != null) {
            s.append(" It was due on ").append(DAY.format(facts.oldestDueOn())).append('.');
        }
        if (p != null && (WAITING.equals(p.state()) || DUE_TODAY.equals(p.state()))) {
            s.append(" Thank you for saying you will pay ")
                    .append(Money.display(p.amountMinor(), facts.currency()))
                    .append(DUE_TODAY.equals(p.state()) ? " today, " : " on ")
                    .append(WEEKDAY.format(p.promisedOn()))
                    .append('.');
        } else if (p != null && BROKEN.equals(p.state())) {
            s.append(" You planned to pay ")
                    .append(Money.display(p.amountMinor(), facts.currency()))
                    .append(" on ")
                    .append(WEEKDAY.format(p.promisedOn()))
                    .append(". Please tell us a new day that suits you.");
        } else {
            s.append(" Please pay when you can, or reply with a day that suits you.");
        }
        s.append(" Thank you. Reply STOP if you would rather not get these reminders.");
        return s.toString();
    }
}
